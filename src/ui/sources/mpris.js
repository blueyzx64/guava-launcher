import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

const PREFIX = 'org.mpris.MediaPlayer2.';
const OBJ = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';
const ROOT = 'org.mpris.MediaPlayer2';
// A paused player keeps the media orb this long, then lets it go (a paused browser tab must not hold it forever)
const PAUSED_KEEP_S = 300;

/** Media activity from the first MPRIS player that is playing, or paused for less than PAUSED_KEEP_S. */
export class MprisSource {
    constructor({disposer, activities, onChange}) {
        this._d = disposer;
        this._act = activities;
        this._onChange = onChange;
        this._players = new Map(); // bus name -> {proxy, id}
        this._pausedAt = new Map(); // bus name -> monotonic s when it last became Paused
        this._expiry = 0;
        this._bus = Gio.DBus.session;
        this._sub = this._bus.signal_subscribe('org.freedesktop.DBus', 'org.freedesktop.DBus', 'NameOwnerChanged',
            '/org/freedesktop/DBus', null, Gio.DBusSignalFlags.NONE, (_c, _s, _p, _i, _n, params) => {
                const [name, , owner] = params.deep_unpack();
                if (!name.startsWith(PREFIX)) return;
                if (owner) this._add(name); else this._remove(name);
            });
        this._d.add(() => {
            this._bus.signal_unsubscribe(this._sub);
            if (this._expiry) GLib.Source.remove(this._expiry);
            this._expiry = 0;
            for (const name of [...this._players.keys()]) this._drop(name);
        });
        this._bus.call('org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames', null, null,
            Gio.DBusCallFlags.NONE, -1, null, (c, r) => {
                try {
                    const [names] = c.call_finish(r).deep_unpack();
                    names.filter(n => n.startsWith(PREFIX)).forEach(n => this._add(n));
                } catch (e) { console.warn(`guava-launcher: mpris list: ${e.message}`); }
            });
    }

    _add(name) {
        if (this._players.has(name)) return;
        Gio.DBusProxy.new(this._bus, Gio.DBusProxyFlags.NONE, null, name, OBJ, PLAYER, null, (_o, res) => {
            try {
                const p = Gio.DBusProxy.new_finish(res);
                if (this._players.has(name) || this._gone?.has(name)) { this._gone?.delete(name); return; }
                this._players.set(name, {proxy: p, id: p.connect('g-properties-changed', () => this._sync())});
                this._sync();
            } catch (e) { console.warn(`guava-launcher: mpris ${name}: ${e.message}`); }
        });
    }

    _remove(name) {
        if (!this._players.has(name)) (this._gone ??= new Set()).add(name); // its proxy is still being made
        this._drop(name);
        this._sync();
    }

    _drop(name) {
        const p = this._players.get(name);
        if (p) { p.proxy.disconnect(p.id); p.proxy.run_dispose?.(); }
        this._players.delete(name);
        this._pausedAt.delete(name);
    }

    _current() {
        const now = GLib.get_monotonic_time() / 1e6;
        let paused = null, soonest = Infinity;
        for (const [name, {proxy: p}] of this._players) {
            const st = p.get_cached_property('PlaybackStatus')?.unpack();
            if (st !== 'Paused') this._pausedAt.delete(name);
            if (st === 'Playing') return p;
            if (st !== 'Paused') continue;
            if (!this._pausedAt.has(name)) this._pausedAt.set(name, now);
            const left = this._pausedAt.get(name) + PAUSED_KEEP_S - now;
            if (left <= 0) continue;
            soonest = Math.min(soonest, left);
            paused ??= p;
        }
        // Look again when the oldest kept pause runs out
        if (this._expiry) { GLib.Source.remove(this._expiry); this._expiry = 0; }
        if (paused && Number.isFinite(soonest)) {
            this._expiry = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, Math.ceil(soonest) + 1, () => { this._expiry = 0; this._sync(); return GLib.SOURCE_REMOVE; });
        }
        return paused;
    }

    _sync() {
        const p = this._current();
        this._proxy = p;
        if (!p) { if (this._act.end('media')) this._onChange(); return; }
        const meta = p.get_cached_property('Metadata')?.deep_unpack() ?? {};
        const str = k => meta[k]?.deep_unpack?.() ?? meta[k] ?? '';
        const artist = meta['xesam:artist']?.deep_unpack?.() ?? [];
        const data = {
            title: str('xesam:title') || 'Unknown', artist: Array.isArray(artist) ? artist.join(', ') : String(artist),
            art: str('mpris:artUrl'), playing: p.get_cached_property('PlaybackStatus')?.unpack() === 'Playing',
            position: 0, length: Number(str('mpris:length')) / 1e6 || 0,
        };
        const had = this._act.has('media');
        if (had) this._act.update('media', data); else this._act.start('media', data);
        this._onChange();
    }

    /** @param {'PlayPause'|'Next'|'Previous'} cmd */
    command(cmd) {
        this._proxy?.call(cmd, null, Gio.DBusCallFlags.NONE, -1, null, null);
    }

    /**
     * Brings the playing app forward (MPRIS Raise; an app that cannot raise itself is activated by its desktop entry) and hands
     * `opened` the app ({name, gicon}) for the pill's "Opening <app>".
     */
    raise(opened) {
        const p = this._proxy;
        if (!p) return;
        const name = p.get_name(), get = (prop, cb) => this._bus.call(name, OBJ, 'org.freedesktop.DBus.Properties', 'Get',
            new GLib.Variant('(ss)', [ROOT, prop]), null, Gio.DBusCallFlags.NONE, -1, null, (c, r) => {
                try { cb(c.call_finish(r).deep_unpack()[0].deep_unpack()); } catch { cb(null); }
            });
        get('DesktopEntry', entry => get('CanRaise', canRaise => get('Identity', identity => {
            const app = entry ? Shell.AppSystem.get_default().lookup_app(`${entry}.desktop`) : null;
            if (canRaise || !app) this._bus.call(name, OBJ, ROOT, 'Raise', null, null, Gio.DBusCallFlags.NONE, -1, null, null);
            else app.activate();
            const label = app?.get_name() ?? identity;
            if (label) opened({name: label, gicon: app?.get_icon() ?? null});
        })));
    }

    /** Elapsed seconds, read on demand (Position is not signalled). */
    position(cb) {
        const p = this._proxy;
        if (!p) return cb(0);
        this._bus.call(p.get_name(), OBJ, 'org.freedesktop.DBus.Properties', 'Get', new GLib.Variant('(ss)', [PLAYER, 'Position']),
            null, Gio.DBusCallFlags.NONE, -1, null, (c, r) => {
                try { cb(Number(c.call_finish(r).deep_unpack()[0].deep_unpack()) / 1e6); } catch { cb(0); }
            });
    }
}
