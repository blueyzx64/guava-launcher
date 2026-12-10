// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {OPEN, openPoint} from '../model/windowOpen.js';

/** Timings for a normal window opening and closing (guava-motion STANDARDS section 6). */
export const WINDOW_FX = Object.freeze({
    openMs: 480,
    closeMs: 300,
    rows: 24, // mesh rows of the open (each is straight across)
    glide: [0.1, 0.85], // the pointer's share of the open: it sets off a little after the window and lands before it
    bow: 0.2, // how far the pointer's path bows out, as a share of its length
    lineEnd: 0.55, // the close has folded the window into a line by this share of its time
});

const clamp01 = x => Math.min(Math.max(x, 0), 1);
const mix = (a, b, t) => a + (b - a) * t;
const easeIn = t => t * t * t;
const inOut = t => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/** The window drawn through model/windowOpen.js at time `t`; rows are worked out once per frame, not per vertex. */
const StreamEffect = GObject.registerClass({GTypeName: 'GuavaStreamEffect'}, class StreamEffect extends Clutter.DeformEffect {
    _init(sx, sy) {
        super._init();
        this._sx = sx;
        this._sy = sy;
        this._rows = [];
        this.set_n_tiles(4, WINDOW_FX.rows);
    }

    setTime(t) {
        this._rows = [];
        for (let j = 0; j <= WINDOW_FX.rows; j++) {
            const ty = j / WINDOW_FX.rows;
            const l = openPoint(this._sx, this._sy, 0, ty, t), r = openPoint(this._sx, this._sy, 1, ty, t);
            this._rows.push([l.x, r.x, l.y]);
        }
        this.invalidate();
    }

    vfunc_deform_vertex(width, height, v) {
        const [l, r, y] = this._rows[Math.round(v.ty * WINDOW_FX.rows)];
        v.x = (l + (r - l) * v.tx) * width;
        v.y = y * height;
    }
});

/**
 * A normal window opens out of the point it was launched from (where the pointer is), streamed in from the top down, and the pointer
 * glides along a curve to its middle; it closes like an old television: folded into a bright line across its middle, the line then shrinks to nothing.
 * GNOME's own map and destroy handlers are blocked; every other kind of window is handed back to them.
 */
export class WindowEffects {
    constructor({disposer, settings}) {
        this._settings = settings;
        this._pointer = global.stage.get_context().get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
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
            this._pointer = null;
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

        const stream = new StreamEffect(sx, sy);
        actor.add_effect_with_name('guava-open', stream);
        const glide = this._settings.get_boolean('pointer-to-new-window') ? this._glide(actor, [px, py]) : null;
        const frame = t => {
            stream.setTime(t);
            actor.opacity = Math.round(255 * clamp01(t / OPEN.fade));
            glide?.(t);
        };
        frame(0);
        actor.show();
        const start = () => this._run(actor, WINDOW_FX.openMs, frame, () => {
            actor.remove_effect(stream);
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

    /**
     * The pointer's path from `from` to the middle of the window, bowed into a curve; returns `step(t)` for the open's time. The
     * pointer is left alone once the user moves it.
     */
    _glide(actor, from) {
        let last = from;
        return t => {
            if (!last) return;
            const [x0, y0] = global.get_pointer();
            if (Math.abs(x0 - last[0]) > 2 || Math.abs(y0 - last[1]) > 2) { last = null; return; }
            // The window may still be put in place while it opens: aim at where it is now
            const r = actor.meta_window.get_frame_rect();
            const to = [r.x + r.width / 2, r.y + r.height / 2];
            const dx = to[0] - from[0], dy = to[1] - from[1];
            const bend = [(from[0] + to[0]) / 2 - dy * WINDOW_FX.bow, (from[1] + to[1]) / 2 + dx * WINDOW_FX.bow];
            const [a, b] = WINDOW_FX.glide, u = inOut(clamp01((t - a) / (b - a)));
            const p = i => (1 - u) ** 2 * from[i] + 2 * (1 - u) * u * bend[i] + u * u * to[i];
            last = [p(0), p(1)];
            this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...last);
        };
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
