// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {tileZone, zoneRect} from '../model/windowPlace.js';
import {claimNextWindow, maximizeNew, placeFrame} from './windowFocus.js';
import {giveOwnSpace} from './windowMotion.js';

const MOTION = Object.freeze({
    startPx: 16, // the pointer moves this far with the button down before the icon lifts out
    iconPx: 64, // the lifted icon
    previewMs: 220, // the tile outline grows in and follows the zone, ease-out
    fadeMs: 160, // the icon and outline fade away
    fallbackMs: 2000, // a running app that opened no new window by then: its latest window is tiled instead
});

const scaled = ms => Math.round(ms * St.Settings.get().slow_down_factor);
const OUT = Clutter.AnimationMode.EASE_OUT_QUAD;

/** `w` takes the `zone` half of monitor `mon`, or for 'full' the whole screen on a workspace of its own. */
function tile(w, zone, mon) {
    if (w.get_monitor() !== mon) w.move_to_monitor(mon);
    if (zone === 'full') {
        if (maximizeNew(w)) giveOwnSpace(w);
        return;
    }
    placeFrame(w, zoneRect(zone, Main.layoutManager.getWorkAreaForMonitor(mon)));
    // Full height is a tile to the app: GTK squares its corners as it does for GNOME's own tiles
    w.set_maximize_flags(Meta.MaximizeFlags.VERTICAL);
}

/** Open `app` with its window in `zone`: a new window when it can make one, else its open window. */
function openTiled(app, zone, mon, island) {
    const wins = app.get_windows().filter(w => w.get_window_type() === Meta.WindowType.NORMAL);
    const running = app.state === Shell.AppState.RUNNING;
    if (running && wins.length && !app.can_open_new_window()) {
        tile(wins[0], zone, mon);
        Main.activateWindow(wins[0]);
        return;
    }
    const place = w => tile(w, zone, mon);
    if (running && wins.length) {
        // Some apps answer New Window by raising the one they have: that one is tiled once it is clear no window is coming
        claimNextWindow(app.get_id(), place, {fallbackMs: MOTION.fallbackMs, onTimeout: () => {
            const w = app.get_windows().find(x => x.get_window_type() === Meta.WindowType.NORMAL);
            if (w) place(w);
        }});
        app.open_new_window(-1);
    } else {
        claimNextWindow(app.get_id(), place);
        app.activate();
    }
    island.launched?.();
    island.opening?.({name: app.get_name(), gicon: app.get_icon(), running});
}

// Keys that only modify another (a lone Shift does not end the drag; Super does, it opens the overview or the island)
const MODIFIERS = new Set([Clutter.KEY_Shift_L, Clutter.KEY_Shift_R, Clutter.KEY_Control_L, Clutter.KEY_Control_R, Clutter.KEY_Alt_L,
    Clutter.KEY_Alt_R, Clutter.KEY_Caps_Lock, Clutter.KEY_ISO_Level3_Shift]);

/**
 * Lifting an app out of the island: its icon follows the pointer over the whole screen, GNOME's tile outline shows where it will go
 * (the left or right half, or the whole screen from the middle strip, on a workspace of its own), and letting go opens it there. Letting go over the top bar,
 * Escape, or anything else that takes over the screen (Super, the overview, a screenshot, a system dialog, any other key) puts it
 * down; a notification does not. Global shortcuts keep working during the drag. The island closes as the icon lifts out.
 */
class TileDrag {
    constructor(app, island) {
        this._app = app;
        this._island = island;
        this._zone = null;
        this._mon = -1;
        const ui = Main.layoutManager.uiGroup;
        this._preview = new St.Widget({style_class: 'tile-preview gl-drag-tile', visible: false, reactive: false});
        ui.add_child(this._preview);
        this._catcher = new St.Widget({reactive: true, x: 0, y: 0, width: global.stage.width, height: global.stage.height});
        ui.add_child(this._catcher);
        const s = MOTION.iconPx;
        this._icon = new St.Icon({gicon: app.get_icon(), icon_size: s, width: s, height: s, reactive: false, opacity: 0, scale_x: 0.85, scale_y: 0.85});
        this._icon.set_pivot_point(0.5, 0.5);
        this._catcher.add_child(this._icon);
        // NORMAL, not POPUP: Super, Print and the other shortcuts still work, and each of them ends the drag
        this._grab = Main.pushModal(this._catcher, {actionMode: Shell.ActionMode.NORMAL});
        this._catcher.connect('motion-event', (_a, e) => { this._move(...e.get_coords()); return Clutter.EVENT_STOP; });
        this._catcher.connect('button-release-event', () => { this._finish(true); return Clutter.EVENT_STOP; });
        this._catcher.connect('key-press-event', (_a, e) => {
            if (MODIFIERS.has(e.get_key_symbol())) return Clutter.EVENT_PROPAGATE;
            this._finish(false);
            return Clutter.EVENT_PROPAGATE;
        });
        const cancel = () => this._finish(false);
        this._watch = [
            [Main.overview, Main.overview.connect('showing', cancel)],
            [Main.layoutManager, Main.layoutManager.connect('system-modal-opened', cancel)],
            [global.display, global.display.connect('overlay-key', cancel)],
        ];
        if (Main.screenshotUI) this._watch.push([Main.screenshotUI, Main.screenshotUI.connect('screenshot-taken', cancel)]);
        this._move(...global.get_pointer());
        this._icon.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: scaled(MOTION.fadeMs), mode: OUT});
        island.collapse();
    }

    _move(x, y) {
        const s = MOTION.iconPx;
        this._icon.set_position(Math.round(x - s / 2), Math.round(y - s / 2));
        const mon = global.display.get_current_monitor();
        const geo = Main.layoutManager.monitors[mon];
        const zone = geo ? tileZone(x, y, geo, Main.layoutManager.getWorkAreaForMonitor(mon).y) : null;
        if (zone === this._zone && mon === this._mon) return;
        this._zone = zone;
        this._mon = mon;
        this._showPreview(zone ? zoneRect(zone, Main.layoutManager.getWorkAreaForMonitor(mon)) : null);
    }

    /** The outline grows in from just inside the zone, then glides between zones; it fades over the top bar. */
    _showPreview(r) {
        const p = this._preview, ms = scaled(MOTION.previewMs);
        p.remove_all_transitions();
        if (!r) {
            if (p.visible) p.ease({opacity: 0, duration: scaled(MOTION.fadeMs), mode: OUT, onStopped: () => p.hide()});
            return;
        }
        if (!p.visible || p.opacity === 0) {
            const inset = 24;
            p.set_position(r.x + inset, r.y + inset);
            p.set_size(Math.max(1, r.width - 2 * inset), Math.max(1, r.height - 2 * inset));
            p.opacity = 0;
            p.show();
        }
        p.ease({x: r.x, y: r.y, width: r.width, height: r.height, opacity: 255, duration: ms, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
    }

    _finish(dropped) {
        if (this._done) return;
        this._done = true;
        for (const [o, id] of this._watch ?? []) o.disconnect(id);
        this._watch = null;
        if (this._grab) Main.popModal(this._grab);
        this._grab = null;
        const zone = dropped ? this._zone : null, mon = this._mon;
        const fade = scaled(MOTION.fadeMs);
        this._preview.remove_all_transitions();
        this._preview.ease({opacity: 0, duration: fade, mode: OUT, onStopped: () => this._preview.destroy()});
        this._icon.remove_all_transitions();
        this._icon.ease({opacity: 0, scale_x: zone ? 1.15 : 0.8, scale_y: zone ? 1.15 : 0.8, duration: fade, mode: OUT, onStopped: () => this._catcher.destroy()});
        this._catcher.reactive = false;
        if (zone) openTiled(this._app, zone, mon, this._island);
    }
}

/**
 * Drag `actor` (an app's row or cell in the island) onto either half of a screen to open the app tiled there, or onto the middle for
 * the whole screen on a new workspace. Setting: drag-to-tile.
 * @param {Clutter.Actor} actor @param {string} appId
 * @param {{collapse: () => void, flag?: (k: string) => boolean, launched?: () => void, opening?: (o) => void}} island
 */
export function addDragToTile(actor, appId, island) {
    const pan = new Clutter.PanGesture({min_n_points: 1, max_n_points: 1, begin_threshold: MOTION.startPx});
    pan.connect('may-recognize', () => island.flag?.('drag-to-tile') ?? true);
    pan.connect('recognize', () => {
        const app = Shell.AppSystem.get_default().lookup_app(appId);
        if (app) new TileDrag(app, island);
    });
    actor.add_action(pan);
}
