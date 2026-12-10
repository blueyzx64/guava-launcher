// SPDX-License-Identifier: GPL-3.0-or-later
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/** The gap in force now, for code that tiles windows itself (two halves keep it between them). */
export let windowGap = 0;

/**
 * Space around maximised and tiled windows (setting window-gap): an empty strip along each edge of every monitor reserves it, so
 * the work area GNOME maximises and tiles into keeps clear of the edges. On the primary monitor the top strip also covers the top
 * bar when the bar reserves its own height (autohide off). Fullscreen windows ignore the work area and stay edge to edge.
 */
export class WindowGaps {
    constructor({disposer, settings}) {
        this._settings = settings;
        this._strips = [];
        const sync = () => this._sync();
        disposer.connect(settings, 'changed::window-gap', sync);
        disposer.connect(settings, 'changed::top-bar-autohide', sync);
        disposer.connect(Main.layoutManager, 'monitors-changed', sync);
        disposer.add(() => { this._clear(); windowGap = 0; });
        this._sync();
    }

    _clear() {
        for (const s of this._strips) {
            Main.layoutManager.removeChrome(s);
            s.destroy();
        }
        this._strips = [];
    }

    _sync() {
        this._clear();
        const gap = this._settings.get_int('window-gap');
        windowGap = Math.max(0, gap);
        if (gap <= 0) return;
        const lm = Main.layoutManager;
        const bar = this._settings.get_boolean('top-bar-autohide') ? 0 : lm.panelBox.height;
        for (const m of lm.monitors) {
            const top = gap + (m === lm.primaryMonitor ? bar : 0);
            for (const [x, y, width, height] of [[m.x, m.y, m.width, top], [m.x, m.y + m.height - gap, m.width, gap],
                [m.x, m.y, gap, m.height], [m.x + m.width - gap, m.y, gap, m.height]]) {
                const strip = new St.Widget({x, y, width, height, reactive: false});
                lm.addChrome(strip, {affectsStruts: true});
                this._strips.push(strip);
            }
        }
    }
}
