// SPDX-License-Identifier: GPL-3.0-or-later
// Struts off, fullscreen tracking off and unredirect while a window is under the bar follow Hide Top Bar (struts and unredirect).
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {watchPointer} from '../lib/pointerWatch.js';
import {WindowSignals} from '../lib/windowSignals.js';

const SHOWN_TYPES = new Set([Meta.WindowType.NORMAL, Meta.WindowType.DIALOG, Meta.WindowType.MODAL_DIALOG, Meta.WindowType.UTILITY]);
// Quick both ways and never slowed with the animation speed
const HIDE = Object.freeze({showMs: 160, hideMs: 180, lingerMs: 500, edge: 3, pollMs: 30});

/**
 * The top bar hides while a window touches it (setting top-bar-autohide). It reserves no strip of the screen, so
 * maximised windows reach the top edge; a window under the bar (or a fullscreen app) slides the bar up out of sight, and the island,
 * which is part of the bar, goes with it at rest. The bar comes back while the pointer is at the top edge or on the bar, while one of
 * its menus is open, while the pointer is on something that belongs to the bar (`holds`: its overflow drawer), and
 * while the island shows something (an event, a panel, a card): `islandOut` says so.
 */
export class TopBarHide {
    /** @param {{disposer, settings, onAway: (away: boolean, over: boolean) => void}} o onAway: the island rests out of sight (away), or the bar
     * was called back over a window and the island with it (over) */
    constructor({disposer, settings, onAway, follower = () => null, holds = () => false}) {
        this._d = disposer;
        this._holds = holds;
        this._follower = follower;
        this._settings = settings;
        this._onAway = onAway;
        this._covered = false;
        this._shown = true;
        this._islandOut = false;
        this._menus = 0;
        this._hover = false;
        this._leaveId = 0;
        this._later = 0;
        this._unredirect = false;
        this._watch = null;
        this._wins = new WindowSignals({onGone: () => this._queue()});
        const q = () => this._queue();
        this._d.connect(global.display, 'in-fullscreen-changed', q);
        for (const s of ['size-changed', 'minimize', 'unminimize', 'map', 'destroy', 'switch-workspace']) this._d.connect(global.window_manager, s, q);
        this._d.connect(global.display, 'restacked', q);
        this._d.connect(global.display, 'window-created', (_d, w) => { this._track(w); q(); });
        this._d.connect(global.workspace_manager, 'active-workspace-changed', q);
        this._d.connect(Main.layoutManager, 'monitors-changed', q);
        this._d.connect(Main.overview, 'showing', q);
        this._d.connect(Main.overview, 'hidden', q);
        this._d.connect(settings, 'changed::top-bar-autohide', () => this._apply());
        for (const item of Object.values(Main.panel.statusArea)) {
            if (item.menu) this._d.connect(item.menu, 'open-state-changed', (_m, open) => { this._menus = Math.max(0, this._menus + (open ? 1 : -1)); this._sync(); });
        }
        for (const a of global.get_window_actors()) this._track(a.meta_window);
        // The island is part of the bar: it rides its slide, the same frame, never on a timing of its own
        this._d.connect(Main.layoutManager.panelBox, 'notify::translation-y', () => this._follow());
        this._d.add(() => this._teardown());
        this._apply();
    }

    get on() { return this._settings.get_boolean('top-bar-autohide'); }

    /** The island shows something (an event, a panel, a card): the bar comes with it. */
    set islandOut(on) {
        if (on === this._islandOut) return;
        this._islandOut = on;
        this._sync();
    }

    _apply() {
        this._setStrut(!this.on);
        this._setTrackFullscreen(!this.on);
        this._sync();
    }

    _track(w) {
        const q = () => this._queue();
        this._wins.watch(w, {'position-changed': q, 'size-changed': q});
    }

    _queue() {
        if (this._later) return;
        this._later = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
            this._later = 0;
            this._sync();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** A shown window on the primary monitor's current workspace whose frame reaches the bar's strip. */
    _touching() {
        if (Main.sessionMode.isLocked || !Main.sessionMode.hasWindows) return false;
        const m = Main.layoutManager.primaryMonitor;
        if (!m) return false;
        const pi = Main.layoutManager.primaryIndex, bottom = m.y + Main.layoutManager.panelBox.height;
        return global.workspace_manager.get_active_workspace().list_windows().some(w => {
            if (w.minimized || w.get_monitor() !== pi || !SHOWN_TYPES.has(w.get_window_type()) || !w.showing_on_its_workspace()) return false;
            const r = w.get_frame_rect();
            return r.y < bottom && r.y + r.height > m.y && r.x < m.x + m.width && r.x + r.width > m.x;
        });
    }

    _sync() {
        const covered = this.on && this._touching() && !Main.overview.visible;
        if (covered !== this._covered) {
            this._covered = covered;
            // Over a window that may cover the monitor the compositor must keep drawing the stage (Hide Top Bar)
            if (!covered) this._setUnredirect(false);
            this._watchPointer(covered);
            if (!covered) this._hover = false;
        }
        // The island rests out of sight with the bar; the pointer on the bar brings both
        this._onAway(covered && !this._hover && !this._menus, covered && (this._hover || this._menus > 0));
        this._show(!covered || this._hover || this._menus > 0 || this._islandOut);
    }

    _watchPointer(on) {
        this._watch?.remove();
        this._watch = null;
        if (!on) return;
        const check = (x, y) => {
            const m = Main.layoutManager.primaryMonitor;
            if (!m) return;
            const inX = x >= m.x && x < m.x + m.width;
            const at = (inX && (y <= m.y + HIDE.edge || (this._shown && y < m.y + Main.layoutManager.panelBox.height))) || (this._shown && this._holds(x, y));
            if (at) {
                if (this._leaveId) { GLib.Source.remove(this._leaveId); this._leaveId = 0; }
                if (!this._hover) { this._hover = true; this._sync(); }
            } else if (this._hover && !this._leaveId) {
                this._leaveId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HIDE.lingerMs, () => {
                    this._leaveId = 0;
                    this._hover = false;
                    this._sync();
                    return GLib.SOURCE_REMOVE;
                });
            }
        };
        this._watch = watchPointer(HIDE.pollMs, check);
        check(...global.get_pointer());
    }

    /** The island's frame at the bar's offset (called on every frame of the slide). */
    _follow() {
        const f = this._follower();
        if (f) f.translation_y = Main.layoutManager.panelBox.translation_y;
    }

    _show(on) {
        if (on === this._shown) return;
        this._shown = on;
        const box = Main.layoutManager.panelBox;
        box.remove_transition('translation-y');
        const ms = St.Settings.get().enable_animations ? (on ? HIDE.showMs : HIDE.hideMs) : 0;
        // A fullscreen window is drawn straight to the screen (unredirected) while nothing is over it: the compositor draws the
        // stage only while the bar shows or slides
        if (on) { this._setUnredirect(this._covered); box.show(); }
        box.ease({translation_y: on ? 0 : -box.height, duration: ms, mode: on ? Clutter.AnimationMode.EASE_OUT_CUBIC : Clutter.AnimationMode.EASE_IN_CUBIC,
            onComplete: () => { if (!this._shown) { box.hide(); this._setUnredirect(false); } }});
    }

    /** A rebuilt island takes the bar's offset at once. */
    sync() { this._follow(); }

    _setTrackFullscreen(on) {
        const rec = Main.layoutManager._trackedActors?.find(a => a.actor === Main.layoutManager.panelBox);
        if (!rec || rec.trackFullscreen === on) return;
        rec.trackFullscreen = on;
        Main.layoutManager._updateVisibility?.();
    }

    _setStrut(on) {
        const rec = Main.layoutManager._trackedActors?.find(a => a.actor === Main.layoutManager.panelBox);
        if (!rec || rec.affectsStruts === on) return;
        rec.affectsStruts = on;
        Main.layoutManager._updateRegions();
    }

    _setUnredirect(off) {
        if (off === this._unredirect) return;
        this._unredirect = off;
        if (off) global.compositor.disable_unredirect();
        else global.compositor.enable_unredirect();
    }

    _teardown() {
        if (this._later) global.compositor.get_laters().remove(this._later);
        this._later = 0;
        if (this._leaveId) GLib.Source.remove(this._leaveId);
        this._leaveId = 0;
        this._watch?.remove();
        this._wins.clear();
        this._setUnredirect(false);
        const box = Main.layoutManager.panelBox;
        box.remove_transition('translation-y');
        box.translation_y = 0;
        box.show();
        const f = this._follower();
        if (f) f.translation_y = 0;
        // The lock screen disables the extension: giving the strut back then would push every floating window down (Hide Top Bar)
        if (Main.sessionMode.currentMode !== 'unlock-dialog') this._setStrut(true);
        this._setTrackFullscreen(true);
        this._onAway(false);
    }
}
