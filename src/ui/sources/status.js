import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Keyboard from 'resource:///org/gnome/shell/ui/status/keyboard.js';

import {bluetoothDeviceStatus, bluetoothPowerStatus, dndStatus, inputSourceStatus, networkStatus} from '../../model/pillPeeks.js';

const QUIET_MS = 5000; // the first seconds after enable are the services reporting what already was
const NM = 'org.freedesktop.NetworkManager';
const monotonicMs = () => GLib.get_monotonic_time() / 1000;

/** Wi-Fi on/off and the primary connection coming or going, as a status on the pill. NetworkManager over D-Bus; no NM, no events. */
export class NetworkSource {
    constructor({disposer, feed}) {
        this._feed = feed;
        this._born = monotonicMs();
        this._cur = {wifi: false, primary: null};
        this._gone = 0;
        disposer.add(() => { if (this._gone) GLib.Source.remove(this._gone); this._gone = 0; });
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, NM, '/org/freedesktop/NetworkManager', NM, null, (_o, res) => {
            try {
                this._proxy = Gio.DBusProxy.new_for_bus_finish(res);
            } catch { return; }
            if (!this._proxy.get_name_owner()) return;
            this._cur = {wifi: Boolean(this._prop('WirelessEnabled')), primary: null};
            this._path = this._prop('PrimaryConnection') ?? '/';
            this._lookup(this._path, p => { this._cur = {...this._cur, primary: p}; });
            const id = this._proxy.connect('g-properties-changed', (_p, changed) => this._changed(changed.deep_unpack()));
            disposer.add(() => this._proxy.disconnect(id));
        });
    }

    _prop(name) { return this._proxy.get_cached_property(name)?.deep_unpack(); }

    _changed(changed) {
        if ('WirelessEnabled' in changed) this._emit({...this._cur, wifi: Boolean(this._prop('WirelessEnabled'))});
        if ('PrimaryConnection' in changed) {
            const path = this._prop('PrimaryConnection') ?? '/';
            this._path = path;
            // A connection that drops and returns within 1.5 s (suspend, roaming) is not worth announcing
            if (this._gone) { GLib.Source.remove(this._gone); this._gone = 0; }
            if (path === '/') {
                this._gone = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => { this._gone = 0; this._emit({...this._cur, primary: null}); return GLib.SOURCE_REMOVE; });
            } else {
                this._lookup(path, primary => { if (this._path === path) this._emit({...this._cur, primary}); });
            }
        }
    }

    /** Name and kind of an active connection, asynchronously; null when it cannot be read. */
    _lookup(path, done) {
        if (!path || path === '/') { done(null); return; }
        Gio.DBus.system.call(NM, path, 'org.freedesktop.DBus.Properties', 'GetAll', new GLib.Variant('(s)', ['org.freedesktop.NetworkManager.Connection.Active']),
            null, Gio.DBusCallFlags.NONE, 2000, null, (conn, res) => {
                try {
                    const p = conn.call_finish(res).deep_unpack()[0];
                    const type = p.Type?.deep_unpack() ?? '';
                    done({name: p.Id?.deep_unpack() ?? '', wireless: type === '802-11-wireless'});
                } catch { done(null); }
            });
    }

    _emit(next) {
        const prev = this._cur;
        this._cur = next;
        if (monotonicMs() - this._born < QUIET_MS) return;
        const ev = networkStatus(prev, next);
        if (ev) this._feed()?.status(ev);
    }
}

/** A Bluetooth device connecting or disconnecting, and the adapter switching, as a status. BlueZ over D-Bus; no BlueZ, no events. */
export class BluetoothSource {
    constructor({disposer, feed}) {
        this._feed = feed;
        this._born = monotonicMs();
        const id = Gio.DBus.system.signal_subscribe('org.bluez', 'org.freedesktop.DBus.Properties', 'PropertiesChanged', null, null, Gio.DBusSignalFlags.NONE,
            (_c, _s, path, _i, _n, params) => this._changed(path, ...params.deep_unpack()));
        disposer.add(() => Gio.DBus.system.signal_unsubscribe(id));
    }

    _changed(path, iface, props) {
        if (monotonicMs() - this._born < QUIET_MS) return;
        if (iface === 'org.bluez.Adapter1' && 'Powered' in props) {
            this._feed()?.status(bluetoothPowerStatus(props.Powered.deep_unpack()));
        } else if (iface === 'org.bluez.Device1' && 'Connected' in props) {
            const connected = props.Connected.deep_unpack();
            this._get(path, 'org.bluez.Device1', 'Alias', alias => this._get(path, 'org.bluez.Battery1', 'Percentage', pct =>
                this._feed()?.status(bluetoothDeviceStatus(alias, connected, pct ?? 0))));
        }
    }

    _get(path, iface, name, done) {
        Gio.DBus.system.call('org.bluez', path, 'org.freedesktop.DBus.Properties', 'Get', new GLib.Variant('(ss)', [iface, name]),
            null, Gio.DBusCallFlags.NONE, 2000, null, (conn, res) => {
                try { done(conn.call_finish(res).deep_unpack()[0].deep_unpack()); } catch { done(null); }
            });
    }
}

/** The keyboard layout changed (Super+Space and friends). GNOME's input source manager; skipped if the module lacks it. */
export class InputSource {
    constructor({disposer, feed}) {
        if (typeof Keyboard.getInputSourceManager !== 'function') return;
        const mgr = Keyboard.getInputSourceManager();
        disposer.connect(mgr, 'current-source-changed', (_m, old) => {
            const cur = mgr.currentSource;
            // The first signal is the manager loading its sources, not a switch
            if (!old || !cur) return;
            feed()?.status(inputSourceStatus(cur.displayName));
        });
    }
}

/** Do Not Disturb on or off: tells the pill (notices go to the inbox only) and shows a status. */
export class DndSource {
    constructor({disposer, feed}) {
        this._settings = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        disposer.connect(this._settings, 'changed::show-banners', () => {
            const f = feed();
            if (!f) return;
            f.dnd(this.on);
            f.status(dndStatus(this.on));
        });
    }

    get on() { return !this._settings.get_boolean('show-banners'); }
}
