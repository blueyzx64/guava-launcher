import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {PILL} from '../model/pillTokens.js';

const FLY_MS = 520, STAGGER_MS = 40, HOLD_MS = 650, TUCK_MS = 300; // one window's flight, the gap between, the card's stay, a tuck
const SEED = 40; // px: width a window without a picture leaves (and returns to) the pill at

export function windowsShowing() {
    return global.workspace_manager.get_active_workspace().list_windows()
        .some(w => w.get_window_type() === Meta.WindowType.NORMAL && !w.minimized && !w.skip_taskbar);
}

function family(w) {
    const out = [w];
    w.foreach_transient(t => { out.push(t); return true; });
    return out.map(x => x.get_compositor_private()).filter(Boolean);
}

/** Show desktop as a flight: windows fly into the hidden-windows card and minimise; the card's pictures fly them back out. */
export class DesktopFlight {
    /**
     * @param {{desktop: object, panels: () => object|null, pillRect: () => {x, y, w, h}, afterOverview: (fn: Function) => void}} o
     *   desktop is the DesktopSource (hide, minimizeAll, restore, restoreAll, windows, active)
     */
    constructor({desktop, panels, pillRect, afterOverview, lamp = () => false, cardOpen = () => false}) {
        this._cardOpen = cardOpen; // the desktop circle's own card is open
        this._lamp = lamp; // lamp(into): the magic lamp carries the windows into (true) or out of (false) the pill
        this._dsk = desktop;
        this._panels = panels;
        this._pillRect = pillRect;
        this._afterOverview = afterOverview;
        this._flight = null;
    }

    /** The flight in the air ({clones, actors, timers, timelines, wins}), or null. */
    get current() { return this._flight; }

    toggle() {
        const p = this._panels();
        if (!windowsShowing() && this._dsk.active) {
            this.restore(null, p?.desktopCells() ?? []);
            p?.collapse();
            return;
        }
        this._afterOverview(() => (this._lamp(true) ? this._lampIn() : this._fly()));
    }

    /** Into the pill by the magic lamp: each window flows into the pill's place (its icon geometry) as it minimises. */
    _lampIn() {
        const ws = global.workspace_manager.get_active_workspace();
        const wins = global.display.sort_windows_by_stacking(ws.list_windows().filter(w => w.get_window_type() === Meta.WindowType.NORMAL &&
            !w.minimized && !w.skip_taskbar && w.get_compositor_private())).reverse();
        if (!wins.length) return;
        this.land();
        this._dsk.hide(wins, this._pillRect());
        this._dsk.minimizeAll(null);
    }

    /** Hidden windows come back: each flies out of its picture in the card (or the pill) to its place, GNOME's unminimise effect skipped. */
    restore(only, cells = []) {
        const dsk = this._dsk;
        if (!dsk.active) return;
        this.land();
        const wins = only ? dsk.windows.filter(w => w === only) : dsk.windows;
        if (!wins.length) return;
        // With the card open, it closes into the island first, then the windows flow out of it
        if (this._lamp(false)) {
            const p = this._panels(), panel = p?.state === 'desktopCard', open = panel || this._cardOpen();
            const go = () => { dsk.aim(wins); if (only) dsk.restore(only); else dsk.restoreAll(); };
            if (!open) { go(); return; }
            if (panel) p.collapse();
            this._outGo = go;
            const ms = Math.round((PILL.spring.close.duration * 1000 + 40) * St.Settings.get().slow_down_factor);
            this._outId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { this._outId = 0; this._outGo = null; go(); return GLib.SOURCE_REMOVE; });
            return;
        }
        const live = cells.filter(c => !c.gone && c.pic.mapped);
        const byWin = new Map(live.map(c => [c.win, c]));
        const pill = this._pillRect(), pcx = pill.x + pill.w / 2, pcy = pill.y + pill.h / 2;
        const flight = this._flight = {clones: [], actors: [], timers: [], timelines: [], wins};
        if (only) {
            for (const c of live) {
                if (c.win === only) continue;
                const [x, y] = c.pic.get_transformed_position(), [w, h] = c.pic.get_transformed_size();
                const g = new Clutter.Clone({source: c.pic, x, y, width: w, height: h, reactive: false});
                g.set_pivot_point(0.5, 0.5);
                Main.layoutManager.uiGroup.add_child(g);
                flight.clones.push(g);
                c.pic.opacity = 0;
                g.ease({x: pcx - w / 2, y: pcy - h / 2, scale_x: 0.12, scale_y: 0.12, opacity: 0, duration: TUCK_MS,
                    mode: Clutter.AnimationMode.EASE_IN_CUBIC, onStopped: () => { g.destroy(); flight.clones = flight.clones.filter(x => x !== g); }});
            }
        }
        const starts = new Map();
        for (const w of wins) {
            const fr = w.get_frame_rect(), c = byWin.get(w);
            let x, y, k;
            if (c) { [x, y] = c.pic.get_transformed_position(); k = c.pic.get_transformed_size()[0] / Math.max(1, fr.width); }
            else { k = SEED / Math.max(1, fr.width); x = pcx - fr.width * k / 2; y = pcy - fr.height * k / 2; }
            starts.set(w, {x, y, k});
            for (const a of family(w)) { a.opacity = 0; Main.wm.skipNextEffect(a); flight.actors.push(a); }
        }
        if (only) dsk.restore(only); else dsk.restoreAll();
        let left = 0;
        const finish = () => { for (const a of flight.actors) a.opacity = 255; if (this._flight === flight) this._flight = null; };
        [...wins].reverse().forEach((w, j) => {
            const actor = w.get_compositor_private(), st = starts.get(w);
            if (!actor) return;
            const fr = w.get_frame_rect();
            const clone = new Clutter.Clone({source: actor, reactive: false, x: st.x + (actor.x - fr.x) * st.k, y: st.y + (actor.y - fr.y) * st.k,
                scale_x: st.k, scale_y: st.k, opacity: 0});
            Main.layoutManager.uiGroup.add_child(clone);
            flight.clones.push(clone);
            left++;
            // Restoring ends the activity, which can take the card and its pictures down before this runs
            const c = byWin.get(w), delay = Math.min(wins.length - 1 - j, 5) * STAGGER_MS, pic = c && !c.gone ? c.pic : null;
            // The picture fades as a copy outside the card: the card closes at the same moment, and two fades on top of each other
            // left the window half see-through
            if (pic) {
                const fade = {duration: Math.round(FLY_MS / 5), delay, mode: Clutter.AnimationMode.LINEAR};
                const [gx, gy] = pic.get_transformed_position(), [gw, gh] = pic.get_transformed_size();
                const ghost = new Clutter.Clone({source: pic, x: gx, y: gy, width: gw, height: gh, reactive: false});
                Main.layoutManager.uiGroup.insert_child_below(ghost, clone);
                flight.clones.push(ghost);
                pic.opacity = 0;
                clone.ease({opacity: 255, ...fade});
                ghost.ease({opacity: 0, ...fade, onStopped: () => { ghost.destroy(); flight.clones = flight.clones.filter(x => x !== ghost); }});
            }
            clone.ease({x: actor.x, y: actor.y, scale_x: 1, scale_y: 1, ...pic ? {} : {opacity: 255}, delay,
                duration: FLY_MS, mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC, onStopped: () => {
                    for (const a of family(w)) a.opacity = 255;
                    clone.destroy();
                    flight.clones = flight.clones.filter(x => x !== clone);
                    if (--left === 0) finish();
                }});
        });
        if (!left) finish();
    }

    _fly() {
        const dsk = this._dsk, p = this._panels();
        const ws = global.workspace_manager.get_active_workspace();
        const wins = global.display.sort_windows_by_stacking(ws.list_windows().filter(w => w.get_window_type() === Meta.WindowType.NORMAL &&
            !w.minimized && !w.skip_taskbar && w.get_compositor_private())).reverse();
        if (!wins.length || !p) return;
        this.land();
        dsk.hide(wins, this._pillRect());
        p.openCard('desktopCard');
        const cells = p.desktopCells();
        // GNOME's minimise effect (into the screen's corner, there is no icon to go to) is skipped for the window and its dialogs
        const skip = w => { for (const a of family(w)) Main.wm.skipNextEffect(a); };
        const flight = this._flight = {clones: [], actors: [], timers: [], timelines: [], wins};
        for (const c of cells) c.pic.opacity = 0;
        let left = 0;
        const landed = () => {
            if (--left > 0) return;
            dsk.minimizeAll(skip, () => { for (const a of flight.actors) a.opacity = 255; flight.actors = []; });
            flight.timers.push(GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_MS, () => {
                flight.timers = [];
                if (this._flight === flight) this._flight = null;
                const q = this._panels();
                if (q?.state === 'desktopCard') q.collapse();
                return GLib.SOURCE_REMOVE;
            }));
        };
        const byWin = new Map(cells.map(c => [c.win, c]));
        // The flights start once the card is laid out, so each lands where its picture is
        const starts = [];
        wins.forEach((w, i) => {
            const actor = w.get_compositor_private();
            const c = byWin.get(w);
            const clone = new Clutter.Clone({source: actor, x: actor.x, y: actor.y, reactive: false});
            Main.layoutManager.uiGroup.add_child(clone);
            flight.clones.push(clone);
            // Its dialogs hide with it (they would stay on screen, then fly off to the corner when it minimises)
            for (const a of family(w)) { flight.actors.push(a); a.opacity = 0; }
            left++;
            const fr = w.get_frame_rect();
            const done = () => {
                clone.destroy();
                flight.clones = flight.clones.filter(x => x !== clone);
                if (this._flight !== flight) return; // landed early (land())
                if (c && !c.gone) c.pic.opacity = 255;
                landed();
            };
            const delay = Math.min(i, 5) * STAGGER_MS;
            starts.push(() => {
                // Windows without a cell: into the stack's cell (or the pill), fading as they land
                if (!c) {
                    const top = cells.find(x => x.index === 3) ?? null;
                    let tx, ty, k;
                    if (top && !top.gone) { [tx, ty] = p.finalPosition(top.pic); k = top.k * top.pic.get_parent().scale_x; }
                    else { const r = this._pillRect(); k = SEED / Math.max(1, fr.width); tx = r.x + r.w / 2 - fr.width * k / 2; ty = r.y + r.h / 2 - fr.height * k / 2; }
                    clone.ease({x: tx + (actor.x - fr.x) * k, y: ty + (actor.y - fr.y) * k, scale_x: k, scale_y: k, opacity: 0, delay,
                        duration: FLY_MS, mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC, onStopped: done});
                    return;
                }
                // Tracks the cell's picture each frame (the card is still on its spring)
                const ox = actor.x - fr.x, oy = actor.y - fr.y, x0 = clone.x, y0 = clone.y;
                let px = x0, py = y0, pw = fr.width; // kept if the card closes under the flight
                const tl = new Clutter.Timeline({actor: clone, duration: FLY_MS, delay, progress_mode: Clutter.AnimationMode.EASE_IN_OUT_CUBIC});
                tl.connect('new-frame', () => {
                    const q = tl.get_progress();
                    if (!c.gone) { [px, py] = c.pic.get_transformed_position(); [pw] = c.pic.get_transformed_size(); }
                    const kt = pw / Math.max(1, fr.width), tx = px + ox * kt, ty = py + oy * kt;
                    const k = 1 + (kt - 1) * q;
                    clone.set_scale(k, k);
                    clone.set_position(x0 + (tx - x0) * q, y0 + (ty - y0) * q);
                    const f = Math.max(0, (q - 0.8) / 0.2);
                    clone.opacity = Math.round(255 * (1 - f));
                    if (!c.gone) c.pic.opacity = Math.round(255 * f);
                });
                tl.connect('stopped', () => { if (this._flight === flight) done(); });
                flight.timelines.push(tl);
                tl.start();
            });
        });
        this._afterLayout(cells[0]?.pic ?? null, flight, () => { for (const s of starts) s(); });
    }

    _afterLayout(actor, flight, fn) {
        if (!actor) { fn(); return; }
        let frames = 0;
        const id = global.stage.connect('before-paint', () => {
            if (!actor.has_allocation() && ++frames < 4 && this._flight === flight) return;
            global.stage.disconnect(id);
            flight.paintId = 0;
            if (this._flight === flight) fn();
        });
        flight.paintId = id;
    }

    land() {
        // A restore still waiting for the card to close goes now: never dropped
        if (this._outId) { GLib.Source.remove(this._outId); this._outId = 0; const go = this._outGo; this._outGo = null; go?.(); }
        const f = this._flight;
        if (!f) return;
        this._flight = null;
        if (f.paintId) global.stage.disconnect(f.paintId);
        for (const id of f.timers) GLib.Source.remove(id);
        for (const t of f.timelines) t.stop(); // this._flight is already null: their 'stopped' does nothing
        // Stopping a clone's ease destroys it and drops it from the list: what is left is destroyed here
        for (const c of [...f.clones]) c.remove_all_transitions();
        for (const c of f.clones) c.destroy();
        for (const a of f.actors) a.opacity = 255;
    }
}
