import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {lend} from '../lib/lent.js';
import {quietResize} from '../lib/quietResize.js';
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

const watching = new WeakMap(); // window -> stops its placeFrame watch
const targets = new WeakMap(); // a window being put in place -> the frame size it is going to, or 'max'

/**
 * `w` takes `rect` (a maximised window is unmaximised first), with no resize animation. A client that answers late, or restores its
 * old size as it leaves maximised, is put back when its size changes (for 1.5 s); one with a larger minimum size is then centred on
 * `rect` instead. Called again for the same window, the newer rect wins.
 */
export function placeFrame(w, rect) {
    watching.get(w)?.();
    quietResize.add(w);
    targets.set(w, rect);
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
        watching.delete(w);
        quietResize.delete(w);
        targets.delete(w);
    };
    watching.set(w, stop);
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

/**
 * The claim this new window answers: its app's, or, when its app is not known by that id (an app whose window GNOME cannot match to
 * its launcher, or one known under another id), the oldest claim if the window is its app's only one (a fresh launch, not a second
 * window of something already open).
 */
/** `w` maximised; one not shown yet stays hidden until it is (see WindowFocus._hold). */
export function maximizeNew(w) {
    if (!w.can_maximize()) return false;
    if (!maximized(w)) w.maximize();
    if (!w.get_compositor_private()?.mapped) targets.set(w, 'max');
    return true;
}

function takeClaim(w) {
    const now = GLib.get_monotonic_time();
    claims = claims.filter(c => c.until > now);
    if (!claims.length) return null;
    const app = Shell.WindowTracker.get_default().get_window_app(w);
    let c = app ? claims.find(x => x.appId === app.get_id()) : null;
    if (!c && (!app || app.is_window_backed() || app.get_windows().length <= 1)) c = claims[0];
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
        // Mutter maximises a new window nearly the size of the screen; the new-window size decides that here
        lend(settings, disposer, 'org.gnome.mutter', 'auto-maximize', new GLib.Variant('b', false));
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
            // Placed before its first frame, so it opens straight at its size and place; again once it shows, for a client that
            // set its own size or state meanwhile, or Mutter's placement moving it
            const claim = takeClaim(w);
            const place = () => (claim ? claim.place(w) : this._place(w));
            place();
            const id = w.connect('shown', () => {
                w.disconnect(id);
                if (live) place();
            });
        });
        disposer.connect(global.window_manager, 'map', (_wm, actor) => this._hold(actor));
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
            if (!maximizeNew(w)) this._centre(w);
            return;
        }
        // Every new window the same square, even one that remembers being maximised
        // Before it shows, the monitor Mutter will place it on (the pointer's); after, its own
        const mon = w.get_compositor_private()?.mapped ? w.get_monitor() : global.display.get_current_monitor();
        if (w.resizeable) placeFrame(w, squareRect(w.get_work_area_for_monitor(mon)));
        else this._centre(w);
    }

    /**
     * A window shown before it reached the size Guava gave it (its app answers late, or first drew the size it remembered) stays
     * invisible until it has that size (half a second at most), then fades in: it never shows big and then shrinks. GNOME's map
     * effect still runs on the window; only its content is held back.
     */
    _hold(actor) {
        const w = actor.meta_window, t = w ? targets.get(w) : null;
        if (!t) return;
        if (t === 'max') targets.delete(w);
        const fits = () => {
            if (t === 'max') return maximized(w);
            const r = w.get_frame_rect();
            return !maximized(w) && Math.abs(r.width - t.width) <= 2 && Math.abs(r.height - t.height) <= 2;
        };
        if (fits()) return;
        const kids = actor.get_children();
        for (const k of kids) k.opacity = 0;
        let timeout = 0;
        const reveal = (gone = false) => {
            if (timeout) GLib.Source.remove(timeout);
            timers.delete(timeout);
            timeout = 0;
            w.disconnect(sid);
            w.disconnect(uid);
            stops.delete(reveal);
            if (!gone) for (const k of kids) k.ease({opacity: 255, duration: 150, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
        };
        const sid = w.connect('size-changed', () => { if (fits()) reveal(); });
        const uid = w.connect('unmanaging', () => reveal(true));
        timeout = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 500, () => { timers.delete(timeout); timeout = 0; reveal(); return GLib.SOURCE_REMOVE; });
        timers.add(timeout);
        stops.add(reveal);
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
