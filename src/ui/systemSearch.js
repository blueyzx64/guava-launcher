import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as RemoteSearch from 'resource:///org/gnome/shell/ui/remoteSearch.js';

/** GNOME's own search providers the island asks, and what their results are called on a row. */
const KINDS = Object.freeze({'org.gnome.Settings.desktop': 'Setting', 'org.gnome.Nautilus.desktop': 'File'});

/**
 * Settings pages and the user's files and folders, from the same search providers GNOME's overview asks (Settings, and Files over
 * LocalSearch), loaded the way the overview loads them, so GNOME's Search settings (providers switched off, all of search off) apply.
 * Loaded while idle after login: their D-Bus connections are set up asynchronously, and a query sent before that came back empty.
 */
export class SystemSearch {
    constructor() {
        this._providers = null;
        this._settings = null;
        this._idle = GLib.timeout_add_seconds(GLib.PRIORITY_LOW, 2, () => { this._idle = 0; this._load(); return GLib.SOURCE_REMOVE; });
    }

    _load() {
        if (this._providers) return this._providers;
        this._settings = new Gio.Settings({schema_id: 'org.gnome.desktop.search-providers'});
        let all = [];
        try { all = RemoteSearch.loadRemoteSearchProviders(this._settings); } catch (e) { console.warn(`guava-launcher: search providers: ${e.message}`); }
        this._providers = all.filter(p => p.appInfo && KINDS[p.appInfo.get_id()]);
        return this._providers;
    }

    /**
     * Results for `query`: {Setting: items[], File: items[]}, each item a search row ({kind, name, description, gicon, uri, launch}).
     * @param {string} query @param {number} limit per kind @param {Gio.Cancellable} cancellable
     */
    async search(query, limit, cancellable) {
        const terms = query.trim().split(/\s+/).filter(Boolean);
        const out = {Setting: [], File: []};
        if (!terms.length) return out;
        // A provider that does not answer within 3 s (stuck, still starting) is left out of this query, never waited on
        const limited = pr => new Promise(resolve => {
            const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => { resolve(); return GLib.SOURCE_REMOVE; });
            pr.then(() => { GLib.Source.remove(id); resolve(); }, () => { GLib.Source.remove(id); resolve(); });
        });
        await Promise.all(this._load().map(p => limited((async () => {
            const kind = KINDS[p.appInfo.get_id()];
            const ids = await p.getInitialResultSet(terms, cancellable);
            if (cancellable.is_cancelled() || !ids.length) return;
            const metas = await p.getResultMetas(p.filterResults(ids, limit).slice(0, limit), cancellable);
            if (cancellable.is_cancelled()) return;
            out[kind] = metas.map(m => ({
                kind,
                id: m.id,
                name: m.name,
                description: m.description ?? '',
                gicon: m.createIcon(28)?.gicon ?? p.appInfo.get_icon(),
                uri: kind === 'File' && String(m.id).startsWith('file://') ? m.id : null,
                launch: () => p.activateResult(m.id, terms),
            }));
        })())));
        return out;
    }

    destroy() {
        if (this._idle) GLib.Source.remove(this._idle);
        this._idle = 0;
        this._providers = null;
        this._settings = null;
    }
}
