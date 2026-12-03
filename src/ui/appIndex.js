import Shell from 'gi://Shell';

import {rank} from '../model/search.js';

/** Installed apps for the island's search and the all-apps view. */
export class AppIndex {
    constructor() {
        this._sys = Shell.AppSystem.get_default();
        /** Bumps whenever the installed apps change, so pages built from them know they are stale. */
        this.version = 0;
        this._all = null;
        this._changedId = this._sys.connect('installed-changed', () => { this.version++; this._all = null; });
    }

    destroy() { this._sys.disconnect(this._changedId); }

    _wrap(info) {
        const id = info.get_id();
        return {
            id,
            kind: 'App',
            name: info.get_display_name(),
            gicon: info.get_icon(),
            keywords: (info.get_keywords?.() ?? []).join(' '),
            generic: info.get_generic_name?.() ?? '',
            launch: () => this._sys.lookup_app(id)?.activate(),
            running: () => this._sys.lookup_app(id)?.state === Shell.AppState.RUNNING,
        };
    }

    all() {
        this._all ??= this._sys.get_installed()
            .filter(i => i.should_show())
            .map(i => this._wrap(i))
            .sort((a, b) => a.name.localeCompare(b.name));
        return this._all;
    }

    /** Empty query: the most used apps; otherwise ranked matches. */
    search(query, limit) {
        if (!query.trim()) {
            const used = Shell.AppUsage.get_default().get_most_used().slice(0, limit).map(a => this._wrap(a.get_app_info()));
            return used.length ? used : this.all().slice(0, limit);
        }
        // GNOME's own usage order (most used first) breaks ties between equal matches
        const most = Shell.AppUsage.get_default().get_most_used();
        const usage = new Map(most.map((a, i) => [a.get_id(), most.length - i]));
        return rank(query, this.all(), limit, usage);
    }
}
