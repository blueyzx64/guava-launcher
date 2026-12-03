import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * The overview's search is the pill's. GNOME's entry stays (it still takes the typing) but is invisible and always empty: what is
 * typed opens the search over the overview, whose own field takes the keys from then on.
 */
export class OverviewQuery {
    /** @param {{disposer, panels: () => import('./pillPanels.js').PillPanels|null}} o */
    constructor({disposer, panels}) {
        this._panels = panels;
        const d = disposer;
        d.connect(Main.overview, 'showing', () => { if (!Main.layoutManager._startingUp) this._panels()?.setOverview(true); });
        d.connect(Main.overview, 'hiding', () => this._panels()?.setOverview(false));
        d.connect(Main.overview, 'hidden', () => { const p = this._panels(); p?.setOverview(false); });
        const entry = Main.overview.searchEntry;
        if (entry) {
            entry.opacity = 0;
            d.add(() => { entry.opacity = 255; });
            d.connect(entry.clutter_text, 'text-changed', () => {
                const t = entry.get_text();
                if (!t || !Main.overview.visible) return;
                entry.set_text('');
                const p = this._panels();
                p?.openSearch(p.state === 'search' ? p.query() + t : t);
            });
        }
    }

    /** All apps, from wherever: over the overview when it is open (its Show Apps), else on the desktop. */
    toApps() {
        this._panels()?.openApps();
    }
}
