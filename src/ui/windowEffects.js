// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/** Timings for a normal window opening and closing (guava-motion STANDARDS section 6). */
export const WINDOW_FX = Object.freeze({
    openMs: 420,
    closeMs: 300,
    tilt: 24, // degrees the window leans back at the start of the open
    scale: 0.2, // its size when it leaves the point it opens from
    pinch: 0.85, // how narrow the genie's neck is at the start (1 = a point)
    lineEnd: 0.55, // the close has folded the window into a line by this share of its time
});

const clamp01 = x => Math.min(Math.max(x, 0), 1);
const mix = (a, b, t) => a + (b - a) * t;
// A critically damped spring from 0 to 1 over t in 0..1: quick out, long soft landing, no overshoot
const settle = t => (1 - (1 + 8 * t) * Math.exp(-8 * t)) / (1 - 9 * Math.exp(-8));
const easeIn = t => t * t * t;

/**
 * The genie's neck: rows near the point the window opens from are drawn narrow and pulled towards it, the far rows stay whole.
 * `k` (1 -> 0) is how much is left of the bend; `sx`, `sy` the point in the actor's own 0..1 box.
 */
const NeckEffect = GObject.registerClass({GTypeName: 'GuavaNeckEffect'}, class NeckEffect extends Clutter.DeformEffect {
    _init(sx, sy) {
        super._init();
        this._sx = sx;
        this._sy = sy;
        this._far = Math.max(sy, 1 - sy) || 1;
        this.k = 1;
        this.set_n_tiles(6, 12);
    }

    setBend(k) {
        this.k = k;
        this.invalidate();
    }

    vfunc_deform_vertex(width, _height, v) {
        const n = 1 - Math.abs(v.ty - this._sy) / this._far;
        const s = this.k * n * n;
        const w = 1 - WINDOW_FX.pinch * s;
        v.x = (mix(0.5, this._sx, s) + (v.tx - 0.5) * w) * width;
    }
});

/**
 * A normal window opens out of the point it was launched from (where the pointer is) as a genie, leaning back and straightening up;
 * it closes like an old television: folded into a bright line across its middle, the line then shrinks to nothing.
 * GNOME's own map and destroy handlers are blocked; every other kind of window is handed back to them.
 */
export class WindowEffects {
    constructor({disposer}) {
        this._wm = Main.wm;
        this._shellwm = Main.wm._shellwm;
        this._running = new Map(); // actor -> {timeline, done}
        this._blocked = [];
        for (const sig of ['map', 'destroy']) {
            const id = GObject.signal_handler_find(this._shellwm, {signalId: sig});
            if (!id) { console.warn(`guava-launcher: GNOME's ${sig} effect was not found; window effects are off`); this._unblock(); return; }
            GObject.signal_handler_block(this._shellwm, id);
            this._blocked.push(id);
        }
        disposer.connect(this._shellwm, 'map', (wm, actor) => this._map(actor));
        disposer.connect(this._shellwm, 'destroy', (wm, actor) => this._destroy(actor));
        disposer.connect(this._shellwm, 'kill-window-effects', (wm, actor) => this._finish(actor));
        disposer.add(() => {
            for (const actor of [...this._running.keys()]) this._finish(actor);
            this._unblock();
        });
    }

    _unblock() {
        for (const id of this._blocked) if (GObject.signal_handler_is_connected(this._shellwm, id)) GObject.signal_handler_unblock(this._shellwm, id);
        this._blocked = [];
    }

    _normal(actor) {
        const w = actor.meta_window;
        return w.get_window_type() === Meta.WindowType.NORMAL && !w.is_attached_dialog();
    }

    _map(actor) {
        if (!this._normal(actor)) { this._wm._mapWindow(this._shellwm, actor); return; }
        actor._windowType = Meta.WindowType.NORMAL;
        if (!this._wm._shouldAnimateActor(actor, [Meta.WindowType.NORMAL])) { this._shellwm.completed_map(actor); return; }

        const [px, py] = global.get_pointer();
        const m = Main.layoutManager.monitors[actor.meta_window.get_monitor()];
        const onMonitor = px >= m.x && px < m.x + m.width && py >= m.y && py < m.y + m.height;
        const [x, y] = onMonitor ? [px, py] : [m.x + m.width / 2, m.y + m.height];
        const sx = clamp01((x - actor.x) / actor.width), sy = clamp01((y - actor.y) / actor.height);

        const neck = new NeckEffect(sx, sy);
        actor.add_effect_with_name('guava-open', neck);
        actor.set_pivot_point(sx, sy);
        const frame = p => {
            const e = settle(p);
            actor.scale_x = actor.scale_y = mix(WINDOW_FX.scale, 1, e);
            actor.rotation_angle_x = WINDOW_FX.tilt * (1 - e);
            actor.opacity = Math.round(255 * clamp01(p / 0.3));
            neck.setBend((1 - e) ** 1.5);
        };
        frame(0);
        actor.show();
        const start = () => this._run(actor, WINDOW_FX.openMs, frame, () => {
            actor.remove_effect(neck);
            actor.rotation_angle_x = 0;
            this._wm._mapWindowDone(this._shellwm, actor);
        });
        // GNOME plays the open once the overview has gone (an app launched from it)
        this._wm._mapping.add(actor);
        if (!Main.overview.visible) { start(); return; }
        const id = Main.overview.connect('hidden', () => {
            Main.overview.disconnect(id);
            if (this._wm._mapping.has(actor)) start();
        });
    }

    _destroy(actor) {
        if (!this._normal(actor)) { this._wm._destroyWindow(this._shellwm, actor); return; }
        actor.meta_window.disconnectObject(actor);
        if (!this._wm._shouldAnimateActor(actor, [Meta.WindowType.NORMAL])) { this._shellwm.completed_destroy(actor); return; }

        const line = Math.min(1, 2 / Math.max(actor.height, 1));
        const glow = new Clutter.BrightnessContrastEffect();
        actor.add_effect_with_name('guava-close', glow);
        actor.set_pivot_point(0.5, 0.5);
        const frame = p => {
            const a = easeIn(clamp01(p / WINDOW_FX.lineEnd));
            const b = clamp01((p - WINDOW_FX.lineEnd) / (1 - WINDOW_FX.lineEnd));
            actor.scale_y = mix(1, line, a);
            actor.scale_x = 1 - b * b;
            glow.set_brightness(0.6 * a);
            actor.opacity = Math.round(255 * (1 - b ** 3));
        };
        this._wm._destroying.add(actor);
        this._run(actor, WINDOW_FX.closeMs, frame, () => this._wm._destroyWindowDone(this._shellwm, actor));
    }

    /** `frame(p)` on each frame of the actor's monitor, p 0 -> 1 over `ms`, then `done()` (also when cut short). */
    _run(actor, ms, frame, done) {
        const timeline = new Clutter.Timeline({actor, duration: Math.max(1, Math.round(ms * St.Settings.get().slow_down_factor))});
        this._running.set(actor, {timeline, done});
        timeline.connect('new-frame', () => frame(timeline.get_progress()));
        timeline.connect('stopped', () => this._finish(actor));
        timeline.start();
    }

    _finish(actor) {
        const r = this._running.get(actor);
        if (!r) return;
        this._running.delete(actor);
        r.timeline.stop();
        r.done();
    }
}
