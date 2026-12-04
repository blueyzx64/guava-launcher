import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {lend} from '../lib/lent.js';
import {centred, squareRect} from '../model/windowPlace.js';

const maximized = w => (typeof w.is_maximized === 'function' ? w.is_maximized() : (w.maximized_horizontally && w.maximized_vertically));

// The next new window of an app goes where a caller asked (an app dragged out of the island to a screen edge)
let claims = [];
const timers = new Set();
const stops = new Set(); // placeFrame's watches still running

/**
 * The next window `appId` opens (within `ms`) is handed to `place` instead of opening at the new-window size. With `fallbackMs`,
 * `onTimeout` runs instead if no window came by then (an app that raised the window it had rather than opening one).
 */
export function claimNextWindow(appId, place, {ms = 10000, fallbackMs = 0, onTimeout = null} = {}) {
    const c = {appId, place, until: GLib.get_monotonic_time() + ms * 1000};
    claims.push(c);
    if (!fallbackMs || !onTimeout) return;
    const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, fallbackMs, () => {
        timers.delete(id);
        if (claims.includes(c)) {
            claims = claims.filter(x => x !== c);
            onTimeout();
        }
        return GLib.SOURCE_REMOVE;
    });
    timers.add(id);
}

/**
 * `w` takes `rect` (a maximised window is unmaximised first). A client that answers late, or restores its old size as it leaves
 * maximised, is put back once more when its size changes; one with a larger minimum size is then centred on `rect` instead.
 */
export function placeFrame(w, rect) {
    if (maximized(w)) w.unmaximize();
    w.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
    let tries = 3, timeout = 0;
    const stop = () => {
        if (timeout) GLib.Source.remove(timeout);
        timers.delete(timeout);
        timeout = 0;
        w.disconnect(sid);
        w.disconnect(uid);
        stops.delete(stop);
    };
    const sid = w.connect('size-changed', () => {
        if (maximized(w) || w.fullscreen) return;
        const r = w.get_frame_rect();
        if (r.x === rect.x && r.y === rect.y && r.width === rect.width && r.height === rect.height) return;
        if (tries-- > 0 && (r.width !== rect.width || r.height !== rect.height)) w.move_resize_frame(true, rect.x, rect.y, rect.width, rect.height);
        else w.move_frame(true, Math.round(rect.x + (rect.width - r.width) / 2), Math.round(rect.y + (rect.height - r.height) / 2));
    });
    const uid = w.connect('unmanaging', stop);
    timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1500, () => { timers.delete(timeout); timeout = 0; stop(); return GLib.SOURCE_REMOVE; });
    timers.add(timeout);
    stops.add(stop);
}
function takeClaim(w) {
    const now = GLib.get_monotonic_time();
    claims = claims.filter(c => c.until > now);
    const id = Shell.WindowTracker.get_default().get_window_app(w)?.get_id();
    const c = id ? claims.find(x => x.appId === id) : null;
    if (c) claims = claims.filter(x => x !== c);
    return c;
}

/**
 * New windows open centred, at the new-window size (a square 70 % of the screen's height, or filling the screen), and take the focus.
 * A window that asks for attention (Files showing a folder from another app) comes to the workspace and monitor you are on.
 * Mutter centres new windows itself too (center-new-windows, set while the extension runs unless the user set it).
 */
export class WindowFocus {
    constructor({disposer, settings}) {
        this._settings = settings;
        lend(settings, disposer, 'org.gnome.mutter', 'center-new-windows', new GLib.Variant('b', true));
        let live = true;
        disposer.add(() => {
            live = false;
            claims = [];
            for (const stop of [...stops]) stop();
            for (const id of timers) GLib.Source.remove(id);
            timers.clear();
        });
        disposer.connect(global.display, 'window-created', (_d, w) => {
            if (w.get_window_type() !== Meta.WindowType.NORMAL || w.get_transient_for()) return;
            const id = w.connect('shown', () => {
                w.disconnect(id);
                if (!live) return;
                const claim = takeClaim(w);
                if (claim) claim.place(w);
                else this._place(w);
            });
        });
        // Only a window that asked to come forward: a window merely marked urgent (a chat's new message) never takes the keyboard
        disposer.connect(global.display, 'window-demands-attention', (_d, w) => this._bring(w));
    }

    /** A new window at the new-window size (square, fill or the app's own), centred in its monitor's work area; fixed-size ones keep theirs. */
    _place(w) {
        if (w.fullscreen) return;
        const size = this._settings.get_string('new-window-size');
        if (size === 'app') {
            this._centre(w);
            return;
        }
        if (size === 'fill') {
            if (w.can_maximize()) { if (!maximized(w)) w.maximize(); } else this._centre(w);
            return;
        }
        // Every new window the same square, even one that remembers being maximised
        if (w.resizeable) placeFrame(w, squareRect(w.get_work_area_current_monitor()));
        else this._centre(w);
    }

    _centre(w) {
        if (w.fullscreen || maximized(w)) return;
        const r = w.get_frame_rect(), a = w.get_work_area_current_monitor();
        if (r.width < 1 || r.height < 1) return;
        const p = centred(a, r.width, r.height);
        if (p.x !== r.x || p.y !== r.y) w.move_frame(true, p.x, p.y);
    }

    /**
     * A window asking for attention comes to you: to the active workspace and the monitor the pointer is on, centred there, focused.
     * A fullscreen window (or a maximised one with a workspace of its own, or any with attention-brings-window off) stays put and its
     * workspace is shown instead.
     */
    _bring(w) {
        if (!w || w.skip_taskbar || Main.overview.visible) return;
        const t = w.get_window_type();
        if (t !== Meta.WindowType.NORMAL && t !== Meta.WindowType.DIALOG && t !== Meta.WindowType.MODAL_DIALOG) return;
        const root = w.find_root_ancestor() ?? w;
        const own = !this._settings.get_boolean('attention-brings-window') || root.fullscreen ||
            (maximized(root) && this._settings.get_boolean('maximized-workspace'));
        if (!own) {
            const ws = global.workspace_manager.get_active_workspace();
            if (!root.is_on_all_workspaces() && root.get_workspace() !== ws) root.change_workspace(ws);
            const mon = global.display.get_current_monitor();
            if (root.get_monitor() !== mon) {
                root.move_to_monitor(mon);
                this._centre(root);
            }
        }
        Main.activateWindow(w);
    }
}
