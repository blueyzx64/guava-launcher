// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {throwSide} from '../model/throw.js';

const MOTION = Object.freeze({
    tileMs: 460, // a thrown window lands in its half: a spring, one small overshoot
    zeta: 0.72, // its damping ratio (about 3 % overshoot)
    previewMs: 320, // the tile outline grows into place, ease-out-back
    radius: 18, // the outline's corners
});

const scaled = ms => Math.round(ms * St.Settings.get().slow_down_factor);
const maximized = w => (typeof w.is_maximized === 'function' ? w.is_maximized() : (w.maximized_horizontally && w.maximized_vertically));

/** A damped spring from 0 to 1 at t (0..1 of its time), damping ratio zeta: settles near 1 by t = 1. */
function spring(t, zeta = MOTION.zeta) {
    if (t >= 1) return 1;
    const w = 9.5, wd = w * Math.sqrt(1 - zeta * zeta);
    return 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + zeta * w / wd * Math.sin(wd * t));
}

/**
 * Windows with weight: a window thrown sideways lands in that half of the screen with a little bounce; the tile outline grows in
 * with a small overshoot. Setting: throw-to-tile.
 */
export class WindowPhysics {
    constructor({disposer, settings}) {
        this._d = disposer;
        this._settings = settings;
        this._drag = null;
        disposer.connect(global.display, 'grab-op-begin', (_d, w, op) => this._begin(w, op));
        disposer.connect(global.display, 'grab-op-end', (_d, w, op) => this._end(w, op));
        disposer.connect(Main.wm._shellwm, 'show-tile-preview', () => this._dressPreview());
        disposer.connect(Main.overview, 'showing', () => this._stopDrag());
        disposer.add(() => { this._stopDrag(); this._landing?.destroy(); });
    }

    _isMove(op) {
        const o = op & ~Meta.GrabOp.WINDOW_FLAG_UNCONSTRAINED;
        return o === Meta.GrabOp.MOVING || o === Meta.GrabOp.MOVING_UNCONSTRAINED;
    }

    _begin(w, op) {
        if (!w || !this._isMove(op) || w.get_window_type() !== Meta.WindowType.NORMAL) return;
        const actor = w.get_compositor_private();
        if (!actor) return;
        if (!this._settings.get_boolean('throw-to-tile')) return;
        this._stopDrag();
        const [px, py] = global.get_pointer();
        const drag = {w, actor, samples: [{x: px, y: py, t: GLib.get_monotonic_time() / 1000}]};
        this._drag = drag;
        // Pointer samples for the throw, each frame while the grab lasts
        drag.timeline = new Clutter.Timeline({actor, duration: 1000 * 60 * 10});
        drag.timeline.connect('new-frame', () => {
            const [x, y] = global.get_pointer();
            drag.samples.push({x, y, t: GLib.get_monotonic_time() / 1000});
            if (drag.samples.length > 24) drag.samples.shift();
        });
        drag.timeline.start();
    }

    _end(w, op) {
        const drag = this._drag;
        if (!drag || drag.w !== w || !this._isMove(op)) return;
        this._drag = null;
        drag.timeline.stop();
        const side = !maximized(w) ? throwSide(drag.samples) : null;
        if (side) this._throw(drag, side);
    }

    _stopDrag() {
        this._drag?.timeline.stop();
        this._drag = null;
    }

    /**
     * A sideways throw: the window takes that half of its monitor's work area. Its picture (as it was let go) springs from where it is
     * to the half while the window resizes under it, then gives way to the window.
     */
    _throw(drag, side) {
        const {w, actor} = drag;
        const area = w.get_work_area_current_monitor();
        if (!area || area.width < 200) return false;
        const half = Math.floor(area.width / 2);
        const to = {x: side === 'left' ? area.x : area.x + area.width - half, y: area.y, w: half, h: area.height};
        const fr = w.get_frame_rect();
        let content = null;
        try { content = actor.paint_to_content(new Mtk.Rectangle({x: fr.x, y: fr.y, width: fr.width, height: fr.height})); } catch {}
        w.move_resize_frame(true, to.x, to.y, to.w, to.h);
        if (!content || !St.Settings.get().enable_animations) return true;
        this._land(actor, content, {x: fr.x, y: fr.y, w: fr.width, h: fr.height}, to);
        return true;
    }

    /** The thrown window's picture springs from `from` to `to` (stage rects); the window shows again once it is there. */
    _land(actor, content, from, to) {
        this._landing?.destroy();
        const ghost = new Clutter.Actor({content, x: from.x, y: from.y, width: from.w, height: from.h, reactive: false});
        global.window_group.add_child(ghost);
        global.window_group.set_child_above_sibling(ghost, actor);
        this._landing = ghost;
        actor.opacity = 0;
        const tl = new Clutter.Timeline({actor: ghost, duration: scaled(MOTION.tileMs)});
        tl.connect('new-frame', () => {
            const e = spring(tl.get_progress());
            ghost.set_position(from.x + (to.x - from.x) * e, from.y + (to.y - from.y) * e);
            ghost.set_size(Math.max(1, from.w + (to.w - from.w) * e), Math.max(1, from.h + (to.h - from.h) * e));
        });
        const finish = () => {
            if (this._landing === ghost) this._landing = null;
            actor.opacity = 255;
            ghost.ease({opacity: 0, duration: scaled(120), mode: Clutter.AnimationMode.EASE_OUT_QUAD, onStopped: () => ghost.destroy()});
        };
        tl.connect('completed', finish);
        ghost.connect('destroy', () => { tl.stop(); actor.opacity = 255; });
        tl.start();
    }

    /** GNOME's tile outline grows in with a small overshoot (runs after GNOME's handler opened it). */
    _dressPreview() {
        const p = Main.wm._tilePreview;
        if (!p) return;
        for (const prop of ['x', 'y', 'width', 'height']) {
            const t = p.get_transition(prop);
            if (!t) continue;
            t.set_duration(scaled(MOTION.previewMs));
            t.set_progress_mode(Clutter.AnimationMode.EASE_OUT_BACK);
        }
    }
}
