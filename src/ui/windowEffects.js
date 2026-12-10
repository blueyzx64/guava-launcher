// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/** Timings for the close and the pointer's glide to a new window (guava-motion STANDARDS section 6). */
export const WINDOW_FX = Object.freeze({
    glideMs: 420,
    bow: 0.25, // how far the pointer's path bows out, as a share of its length
    closeMs: 300,
    lineEnd: 0.55, // the close has folded the window into a line by this share of its time
});

const clamp01 = x => Math.min(Math.max(x, 0), 1);
const mix = (a, b, t) => a + (b - a) * t;
const easeIn = t => t * t * t;
const inOut = t => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/**
 * A normal window closes like an old television: folded into a bright line across its middle, the line then shrinks to nothing.
 * GNOME's own destroy handler is blocked; every other kind of window is handed back to it. New windows open as GNOME draws them.
 */
export class WindowEffects {
    constructor({disposer, settings}) {
        this._settings = settings;
        this._pointer = global.stage.get_context().get_backend().get_default_seat().create_virtual_device(Clutter.InputDeviceType.POINTER_DEVICE);
        this._wm = Main.wm;
        this._shellwm = Main.wm._shellwm;
        this._running = new Map(); // actor -> {timeline, done}
        disposer.connect(this._shellwm, 'map', (wm, actor) => this._glide(actor));
        disposer.add(() => {
            for (const actor of [...this._running.keys()]) this._finish(actor);
            this._pointer = null;
        });
        // GNOME's close effect is the first handler on the signal (connected when the Shell started)
        this._blocked = GObject.signal_handler_find(this._shellwm, {signalId: 'destroy'});
        if (!this._blocked) { console.warn("guava-launcher: GNOME's close effect was not found; the TV close is off"); return; }
        GObject.signal_handler_block(this._shellwm, this._blocked);
        disposer.connect(this._shellwm, 'destroy', (wm, actor) => this._destroy(actor));
        disposer.connect(this._shellwm, 'kill-window-effects', (wm, actor) => this._finish(actor));
        disposer.add(() => this._unblock());
    }

    _unblock() {
        if (GObject.signal_handler_is_connected(this._shellwm, this._blocked)) GObject.signal_handler_unblock(this._shellwm, this._blocked);
    }

    _normal(actor) {
        const w = actor.meta_window;
        return w.get_window_type() === Meta.WindowType.NORMAL && !w.is_attached_dialog();
    }

    /**
     * A new normal window opens as GNOME draws it and the pointer glides to its middle along an arc: over the top when it sets off
     * below the window, under it when it sets off above. The glide stops as soon as the user moves the pointer.
     */
    _glide(actor) {
        if (!this._normal(actor) || !this._settings.get_boolean('pointer-to-new-window')) return;
        const from = global.get_pointer().slice(0, 2);
        let last = from;
        this._run(actor, WINDOW_FX.glideMs, t => {
            if (!last) return;
            const [x0, y0] = global.get_pointer();
            if (Math.abs(x0 - last[0]) > 2 || Math.abs(y0 - last[1]) > 2) { last = null; return; }
            // The window may still be put in place while it opens: aim at where it is now
            const r = actor.meta_window.get_frame_rect();
            const to = [r.x + r.width / 2, r.y + r.height / 2];
            const lift = Math.hypot(to[0] - from[0], to[1] - from[1]) * WINDOW_FX.bow * (from[1] > to[1] ? -1 : 1);
            const bend = [(from[0] + to[0]) / 2, (from[1] + to[1]) / 2 + lift];
            const u = inOut(t);
            const p = i => (1 - u) ** 2 * from[i] + 2 * (1 - u) * u * bend[i] + u * u * to[i];
            last = [p(0), p(1)];
            this._pointer.notify_absolute_motion(GLib.get_monotonic_time(), ...last);
        }, () => {});
    }

    _destroy(actor) {
        this._finish(actor); // a glide still running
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
