import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import {WindowSignals} from '../../lib/windowSignals.js';

/**
 * Hidden windows (the 'desktop' activity), kept per workspace; the circle and card show only the active workspace's.
 * Show desktop's windows always join; windows minimised any other way join only while `toIsland()`.
 */
export class DesktopSource {
    /**
     * @param {{disposer, activities, onChange: () => void, pillRect?: () => {x, y, w, h}, toIsland?: () => boolean, arrive?: () => void}} o
     * arrive: a window is going into the island or coming out of it (an island out of sight shows for it)
     */
    constructor({disposer, activities, onChange, pillRect = null, toIsland = () => true, arrive = () => {}}) {
        this._toIsland = toIsland;
        this._arrive = arrive;
        this._act = activities;
        this._onChange = onChange;
        this._pillRect = pillRect;
        this._wins = []; // every workspace, front (most recently hidden) first
        this._hidden = new WindowSignals({onGone: w => this._drop(w)}); // the list's windows
        this._watched = new WindowSignals(); // every normal window, for its minimise
        const d = disposer;
        d.connect(global.display, 'window-created', (_d, w) => this._watch(w));
        d.connect(global.workspace_manager, 'active-workspace-changed', () => this._publish());
        for (const a of global.get_window_actors()) this._watch(a.meta_window);
        d.add(() => {
            this._forget();
            this._watched.clear();
        });
        // Windows already minimised when Guava starts are in the list too (when minimised windows go to the island)
        if (this._toIsland()) for (const a of global.get_window_actors()) if (this._eligible(a.meta_window) && a.meta_window.minimized) this._add(a.meta_window);
        this._publish();
    }

    get windows() {
        const ws = global.workspace_manager.get_active_workspace();
        return this._wins.filter(w => w.is_on_all_workspaces() || w.located_on_workspace(ws));
    }

    get active() { return this.windows.length > 0; }

    _eligible(w) {
        return w && w.get_window_type() === Meta.WindowType.NORMAL && !w.skip_taskbar;
    }

    /** Every normal window: minimising it (any way) puts it on the list; its minimise flies into the pill. */
    _watch(w) {
        if (!this._eligible(w) || this._watched.has(w)) return;
        this._watched.watch(w, {'notify::minimized': () => {
            if (!w.minimized || this._wins.includes(w) || !this._toIsland()) return;
            this._arrive();
            this._add(w);
            this._publish();
        }});
        if (this._toIsland()) this._aim([w]);
    }

    owns(w) { return this._wins.includes(w); }

    /** Where minimised windows go changed: in island mode every window aims at the pill again (the dock aims them otherwise). */
    retarget() {
        if (!this._toIsland()) return;
        this._aim(this._watched.windows);
    }

    /** The windows aim at the pill again (it may have moved since they were hidden): the lamp comes out of where it is now. */
    aim(wins) { this._aim(wins); }

    /** The windows' icon geometry is the pill: GNOME's minimise and unminimise effects go into it and come out of it. */
    _aim(wins, pill = this._pillRect?.()) {
        if (!pill) return;
        const rect = new Mtk.Rectangle({x: Math.round(pill.x), y: Math.round(pill.y), width: Math.round(pill.w), height: Math.round(pill.h)});
        for (const w of wins) { try { w.set_icon_geometry(rect); w.foreach_transient(t => { t.set_icon_geometry(rect); return true; }); } catch {} }
    }

    _add(w) {
        if (this._wins.includes(w)) return;
        this._wins.unshift(w);
        this._hidden.watch(w, {
            'notify::minimized': () => {
                if (w.minimized || this._minimizing) return;
                this._arrive(); // it comes out of the island
                this._drop(w);
            },
            'workspace-changed': () => this._queuePublish(),
        });
    }

    /**
     * Show desktop: the windows join the list (front first, ahead of the ones already hidden); the caller minimises them.
     * @param {Meta.Window[]} wins front first, still showing
     * @param {{x, y, w, h}} [pill] the pill on the stage (their icon geometry)
     */
    hide(wins, pill = null) {
        this._arrive();
        this._aim(wins, pill ?? undefined);
        for (const w of [...wins].reverse()) this._add(w);
        this._publish();
    }

    /**
     * Minimise the windows Show desktop just hid, one per frame (each one is work for the compositor; they are already invisible, so
     * nothing shows), without GNOME's minimise effect (they already flew into the pill). `done` runs after the last one.
     */
    minimizeAll(skipEffect, done = () => {}) {
        const todo = this.windows.filter(w => !w.minimized);
        // From idle callbacks, never inside the frame: minimising from Mutter's paint-time hooks aborts the Shell
        const step = () => {
            const w = todo.shift();
            if (w && this._wins.includes(w) && !w.minimized) {
                this._minimizing = true;
                skipEffect?.(w);
                w.minimize();
                this._minimizing = false;
            }
            if (todo.length) { next(); return; }
            done();
        };
        const next = () => { this._laterId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { this._laterId = 0; step(); return GLib.SOURCE_REMOVE; }); };
        next();
    }

    restore(w) {
        if (!this._wins.includes(w)) return;
        w.unminimize();
        w.activate(global.get_current_time());
    }

    /** The active workspace's windows come back (the other workspaces keep theirs). */
    restoreAll() {
        const wins = this.windows;
        // Back to front, so the front window ends on top with the focus
        for (const w of [...wins].reverse()) w.unminimize();
        wins[0]?.activate(global.get_current_time());
        for (const w of wins) this._dropNow(w);
        this._publish();
    }

    _dropNow(w) {
        this._hidden.forget(w);
        this._wins = this._wins.filter(x => x !== w);
    }

    _drop(w) {
        this._dropNow(w);
        this._queuePublish();
    }

    /** A batch of windows coming back (restore all from elsewhere) changes the card once. */
    _queuePublish() {
        if (!this._pubId) this._pubId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { this._pubId = 0; this._publish(); return GLib.SOURCE_REMOVE; });
    }

    _publish() {
        const wins = this.windows;
        if (wins.length) this._act.start('desktop', {windows: wins, count: wins.length});
        else this._act.end('desktop');
        this._onChange();
    }

    _forget() {
        if (this._laterId) { GLib.Source.remove(this._laterId); this._laterId = 0; }
        if (this._pubId) { GLib.Source.remove(this._pubId); this._pubId = 0; }
        this._hidden.clear();
        this._wins = [];
    }
}
