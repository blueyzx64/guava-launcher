// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {springAt, springParams} from '../model/spring.js';
import {throwSide, throwVelocity} from '../model/throw.js';
import {zoneRect} from '../model/windowPlace.js';

const MOTION = Object.freeze({
    tileMs: 460, // a thrown window settles into its half: a critically damped spring of this period
    fadeMs: 160, // its picture gives way to the resized window
    resizeWaitMs: 300, // how long after landing a window may take to draw its new size
    previewMs: 320, // the tile outline grows into place, ease-out-back
    radius: 18, // the outline's corners
});

const scaled = ms => Math.round(ms * St.Settings.get().slow_down_factor);
const maximized = w => (typeof w.is_maximized === 'function' ? w.is_maximized() : (w.maximized_horizontally && w.maximized_vertically));

/**
 * Windows with weight: a window thrown sideways glides into that half of the screen; the tile outline grows in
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
        const r = zoneRect(side, area);
        const to = {x: r.x, y: r.y, w: r.width, h: r.height};
        const fr = w.get_frame_rect();
        let content = null;
        try { content = actor.paint_to_content(new Mtk.Rectangle({x: fr.x, y: fr.y, width: fr.width, height: fr.height})); } catch {}
        // Full height is a tile to the app: GTK squares its corners as it does for GNOME's own tiles
        w.set_maximize_flags(Meta.MaximizeFlags.VERTICAL);
        w.move_resize_frame(true, to.x, to.y, to.w, to.h);
        if (!content || !St.Settings.get().enable_animations) return true;
        this._land(w, actor, content, {x: fr.x, y: fr.y, w: fr.width, h: fr.height}, to, throwVelocity(drag.samples ?? []));
        return true;
    }

    /**
     * The thrown window's picture glides from `from` to `to` (stage rects) on its transform only, both edges together and without
     * overshoot. The window resizes under it, hidden; once its new size has been drawn the two cross-fade, so the reflowed content
     * never jumps into view.
     */
    _land(w, actor, content, from, to, velocity) {
        this._landing?.destroy();
        const ghost = new Clutter.Actor({content, x: from.x, y: from.y, width: from.w, height: from.h, reactive: false});
        global.window_group.add_child(ghost);
        global.window_group.set_child_above_sibling(ghost, actor);
        this._landing = ghost;
        actor.opacity = 0;
        // It carries on at the speed it was thrown and settles without passing its place: the speed is capped at what a
        // critically damped spring can take in without overshooting
        const p = springParams({duration: MOTION.tileMs / 1000}, St.Settings.get().slow_down_factor);
        const carry = (v, d) => (Math.sign(v) === Math.sign(d) ? Math.sign(v) * Math.min(Math.abs(v), p.omega * Math.abs(d)) : 0);
        const vx = carry(velocity?.vx ?? 0, to.x - from.x), vy = carry(velocity?.vy ?? 0, to.y - from.y);
        // Within 0.3 % of its place after 8 / omega: the last step on landing is a pixel or two
        const tl = new Clutter.Timeline({actor: ghost, duration: Math.round(8 / p.omega * 1000)});
        tl.connect('new-frame', () => {
            const t = tl.get_elapsed_time() / 1000;
            const x = springAt(p, from.x, vx, to.x, t).x, y = springAt(p, from.y, vy, to.y, t).x;
            const e = springAt(p, 0, 0, 1, t).x;
            ghost.translation_x = x - from.x;
            ghost.translation_y = y - from.y;
            ghost.set_scale((from.w + (to.w - from.w) * e) / from.w, (from.h + (to.h - from.h) * e) / from.h);
        });
        let landed = false, resized = false, waitId = 0;
        const reveal = () => {
            if (!landed || !resized || this._landing !== ghost) return;
            this._landing = null;
            if (waitId) GLib.Source.remove(waitId);
            waitId = 0;
            w.disconnectObject(ghost);
            // The window's next frame has its new size: the cross-fade starts after it is drawn
            global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                actor.ease({opacity: 255, duration: scaled(MOTION.fadeMs), mode: Clutter.AnimationMode.EASE_OUT_QUAD});
                ghost.ease({opacity: 0, duration: scaled(MOTION.fadeMs), mode: Clutter.AnimationMode.EASE_IN_QUAD, onStopped: () => ghost.destroy()});
                return GLib.SOURCE_REMOVE;
            });
        };
        const r = w.get_frame_rect();
        resized = Math.abs(r.width - to.w) < 2 && Math.abs(r.height - to.h) < 2;
        w.connectObject('size-changed', () => { resized = true; reveal(); }, ghost);
        tl.connect('completed', () => {
            ghost.translation_x = to.x - from.x;
            ghost.translation_y = to.y - from.y;
            ghost.set_scale(to.w / from.w, to.h / from.h);
            landed = true;
            // A window that keeps its own size never reports a new one
            waitId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, MOTION.resizeWaitMs, () => { waitId = 0; resized = true; reveal(); return GLib.SOURCE_REMOVE; });
            reveal();
        });
        ghost.connect('destroy', () => {
            tl.stop();
            if (waitId) GLib.Source.remove(waitId);
            w.disconnectObject(ghost);
            if (this._landing === ghost) this._landing = null;
            actor.remove_transition('opacity');
            actor.opacity = 255;
        });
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
