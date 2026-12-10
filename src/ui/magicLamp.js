// SPDX-License-Identifier: GPL-3.0-or-later
// Taking over GNOME's minimise and unminimise effects follows the Compiz-alike magic lamp effect (hermes83,
// https://github.com/hermes83/compiz-alike-magic-lamp-effect, GPL-3.0-or-later); the geometry is our own (model/genie.js).
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {GENIE, geniePoint, mouth} from '../model/genie.js';

// Columns: a row is linear across, but each tile is drawn as two triangles, and a row that narrows (a wide window's top going into
// the island) skews its content along their diagonal: narrow tiles keep that skew under a pixel instead of a zig-zag across the window
const COLS = 32;

const TYPES = [Meta.WindowType.NORMAL, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.DIALOG];

/**
 * The window actor drawn through the genie mesh at progress `p`. `A` is the effect's texture on the stage (the actor's paint box, with
 * any shadow and invisible borders), `F` the window's frame inside it: the frame flows into the target `T` and the margins go with it
 * (the mesh is linear across, so they stay the frame's straight edges). What has gone past the target's near edge is pressed flat onto
 * it and so not drawn: the window is swallowed. No clip does that, since an actor's clip becomes its paint volume and so the texture
 * (a screen-wide band).
 */
const LampEffect = GObject.registerClass({GTypeName: 'GuavaLampEffect'}, class LampEffect extends Clutter.DeformEffect {
    _init(A, F, T) {
        super._init();
        this._A = A;
        this._F = F;
        this._T = T;
        this.p = 0;
        this._rows = [];
        this.set_n_tiles(COLS, GENIE.rows);
    }

    setProgress(p) {
        this.p = p;
        // Rows are straight across (model/genie.js), so each row's two ends are worked out once per frame, not per vertex
        const A = this._A, F = this._F, T = this._T, m = mouth(F, T, p);
        const x0 = (A.x - F.x) / F.w, x1 = (A.x + A.w - F.x) / F.w;
        this._rows = [];
        for (let j = 0; j <= GENIE.rows; j++) {
            const fy = (A.y + j / GENIE.rows * A.h - F.y) / F.h;
            const a = geniePoint(F, T, x0, fy, p), b = geniePoint(F, T, x1, fy, p);
            this._rows.push([a.x - A.x, b.x - A.x, Math.min(Math.max(a.y, m.y0), m.y1) - A.y]);
        }
        this.invalidate();
    }

    vfunc_deform_vertex(width, height, v) {
        const [l, r, y] = this._rows[Math.round(v.ty * GENIE.rows)];
        // The mesh is in the offscreen's pixels (the actor's size times its scale)
        v.x = (l + (r - l) * v.tx) * width / this._A.w;
        v.y = y * height / this._A.h;
    }
});

/**
 * The magic lamp: a window minimises by flowing into where it goes (its dock slot or the pill: the window's icon
 * geometry, which the dock and Show desktop already set) and comes back out of it the same way. GNOME's own minimise and unminimise
 * handlers are blocked while Guava runs and this one completes the window manager's request when its motion ends.
 */
export class MagicLamp {
    /**
     * @param {{disposer, above?: () => Clutter.Actor|null, target?: (w: Meta.Window) => ({x, y, w, h}|null)}} o
     * above: the chrome the bending window is drawn over (the top bar: the window drops into the island, which is drawn over it);
     * target: where the window goes now (the island, wherever it is when the motion starts), else its icon geometry
     */
    constructor({disposer, above = () => null, target = () => null}) {
        this._d = disposer;
        this._above = above;
        this._where = target;
        this._shellwm = Main.wm._shellwm;
        this._running = new Map(); // actor -> {kind, timeline, effect}
        this._blocked = [];
        for (const sig of ['minimize', 'unminimize']) {
            // GNOME's handler is the first one on the signal (connected when the Shell started)
            const id = GObject.signal_handler_find(this._shellwm, {signalId: sig});
            if (!id) { console.warn(`guava-launcher: GNOME's ${sig} effect was not found; the magic lamp is off`); this._unblock(); return; }
            GObject.signal_handler_block(this._shellwm, id);
            this._blocked.push(id);
        }
        disposer.connect(this._shellwm, 'minimize', (wm, actor) => this._minimize(actor));
        disposer.connect(this._shellwm, 'unminimize', (wm, actor) => this._unminimize(actor));
        disposer.connect(this._shellwm, 'kill-window-effects', (wm, actor) => this._finish(actor));
        disposer.add(() => {
            for (const actor of [...this._running.keys()]) this._finish(actor);
            this._unblock();
        });
    }

    /** GNOME's effects are ours (the lamp runs for every minimise and unminimise). */
    get active() { return this._blocked.length > 0; }

    _unblock() {
        for (const id of this._blocked) if (GObject.signal_handler_is_connected(this._shellwm, id)) GObject.signal_handler_unblock(this._shellwm, id);
        this._blocked = [];
    }

    /** The stage rectangle the window goes to: its icon geometry, else the bottom middle of its monitor. */
    _target(actor) {
        const w = actor.meta_window;
        const live = this._where(w);
        if (live) return live;
        const [ok, r] = w.get_icon_geometry();
        if (ok && r.width > 0 && r.height > 0) return {x: r.x, y: r.y, w: r.width, h: r.height};
        const m = Main.layoutManager.monitors[w.get_monitor()] ?? Main.layoutManager.primaryMonitor;
        return {x: m.x + m.width / 2 - 24, y: m.y + m.height - 48, w: 48, h: 48};
    }

    _minimize(actor) {
        const from = this._take(actor, 'unminimize'); // coming back and sent away again: it turns where it is
        if (!Main.wm._shouldAnimateActor(actor, TYPES)) { this._shellwm.completed_minimize(actor); return; }
        this._run(actor, 'minimize', from ?? 0, 1, GENIE.minimizeMs);
    }

    _unminimize(actor) {
        const from = this._take(actor, 'minimize');
        actor.show();
        if (!Main.wm._shouldAnimateActor(actor, TYPES)) { this._shellwm.completed_unminimize(actor); return; }
        this._run(actor, 'unminimize', from ?? 1, 0, GENIE.restoreMs);
    }

    /** A running motion of `kind` on the actor stops where it is (its request is completed); returns its progress. */
    _take(actor, kind) {
        const r = this._running.get(actor);
        if (!r || r.kind !== kind) return null;
        const p = r.effect.p;
        this._finish(actor);
        return p;
    }

    _run(actor, kind, p0, p1, ms) {
        // The effect's texture is the actor's paint box (with any shadow drawn outside it, and Clutter's padding), not its rectangle
        const [boxed, box] = actor.get_paint_box();
        const A = boxed && box.get_width() > 0 && box.get_height() > 0
            ? {x: box.x1, y: box.y1, w: box.get_width(), h: box.get_height()}
            : {x: actor.x, y: actor.y, w: actor.width, h: actor.height};
        const fr = actor.meta_window.get_frame_rect();
        const W = fr.width > 0 && fr.height > 0 ? {x: fr.x, y: fr.y, w: fr.width, h: fr.height} : A;
        if (A.w < 1 || A.h < 1 || W.w < 1 || W.h < 1) { this._complete(actor, kind); return; }
        const T = this._target(actor);
        const effect = new LampEffect(A, W, T);
        effect.setProgress(p0);
        actor.add_effect_with_name('guava-lamp', effect);
        // Drawn over the top bar and under the island, so the window drops into the island instead of behind the bar:
        // a clone right above the bar paints the window through its effect. The window stays visible under it (the same
        // pixels; a hidden source paints nothing through its clone)
        let clone = null;
        const over = this._above();
        if (over?.get_parent() && over.visible) {
            clone = new Clutter.Clone({source: actor, reactive: false, x: actor.x, y: actor.y});
            over.get_parent().insert_child_above(clone, over);
        }
        const dur = Math.max(1, Math.round(ms * Math.abs(p1 - p0) * St.Settings.get().slow_down_factor));
        const timeline = new Clutter.Timeline({actor, duration: dur});
        const r = {kind, timeline, effect, clone};
        this._running.set(actor, r);
        // The bent window reaches past its own rectangle up to the island, and only that rectangle would be repainted: a smaller window
        // left jagged, half-drawn pieces behind. The box around the window and its target, which the whole motion stays in, is repainted.
        const x = Math.floor(Math.min(A.x, T.x)), y = Math.floor(Math.min(A.y, T.y));
        const area = new Mtk.Rectangle({x, y, width: Math.ceil(Math.max(A.x + A.w, T.x + T.w)) - x, height: Math.ceil(Math.max(A.y + A.h, T.y + T.h)) - y});
        timeline.connect('new-frame', () => {
            effect.setProgress(p0 + (p1 - p0) * timeline.get_progress());
            global.stage.queue_redraw_with_clip(area);
        });
        timeline.connect('stopped', (_t, finished) => { if (finished) this._finish(actor); });
        r.gone = actor.connect('destroy', () => { this._running.delete(actor); r.clone?.destroy(); });
        timeline.start();
    }

    /** The motion on the actor ends: the effect goes and the window manager hears it is done. */
    _finish(actor) {
        const r = this._running.get(actor);
        if (!r) return;
        this._running.delete(actor);
        r.timeline.stop();
        actor.disconnect(r.gone);
        r.clone?.destroy();
        if (actor.get_effect('guava-lamp') === r.effect) actor.remove_effect(r.effect);
        this._complete(actor, r.kind);
    }

    _complete(actor, kind) {
        if (kind === 'minimize') this._shellwm.completed_minimize(actor);
        else this._shellwm.completed_unminimize(actor);
    }
}
