// SPDX-License-Identifier: GPL-3.0-or-later
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {quietResize} from '../lib/quietResize.js';
import {WindowSignals} from '../lib/windowSignals.js';

/**
 * GNOME animates maximise, unmaximise and fullscreen in 250 ms ease-out-quad and slides workspaces in 250 ms; both are retimed here.
 * The workspace slide is retimed only for the moves this module makes itself.
 */
const WINDOW = Object.freeze({
    resizeMs: 420, // maximise / unmaximise / fullscreen: the clone and the window, ease-out-cubic
});

const scaled = ms => Math.round(ms * St.Settings.get().slow_down_factor);

/** Retime the running transitions of `actor` (no-op for those that are not running). */
function retime(actor, props, ms, mode) {
    for (const p of props) {
        const t = actor?.get_transition?.(p);
        if (!t) continue;
        t.set_duration(ms);
        t.set_progress_mode(mode);
    }
}

/**
 * GNOME's size change effect runs a clone of the old frame and the window itself; they are retimed right after GNOME starts them
 * (our size-changed handler is connected after the Shell's, so it runs after it).
 */
export class ResizeMotion {
    constructor({disposer}) {
        disposer.connect(global.window_manager, 'size-changed', (_wm, actor) => {
            const info = actor.__animationInfo;
            if (!info || !St.Settings.get().enable_animations) return;
            // A window Guava is putting in place (a new one, an app tiled from the island) jumps there: no animation to fight
            const quiet = quietResize.has(actor.meta_window);
            const ms = quiet ? 1 : scaled(WINDOW.resizeMs), mode = Clutter.AnimationMode.EASE_OUT_CUBIC;
            retime(actor, ['scale-x', 'scale-y', 'translation-x', 'translation-y'], ms, mode);
            retime(info.clone, ['x', 'y', 'scale-x', 'scale-y', 'opacity'], ms, mode);
        });
    }
}

// Kiwi's timings (apps/moveFullscreenWindow.js): out to its own workspace 600 ms after going fullscreen, back 600 ms after leaving it
// (its resize has played), the slide three times GNOME's for 700 ms
const KIWI = Object.freeze({isolateMs: 600, restoreMs: 600, slowdown: 3, slowdownMs: 700});

/**
 * Activate `ws`, `win` held still while the workspaces slide behind it (GNOME's moving window, as when dragging across), the slide
 * slowed as Kiwi does: GNOME's slow-down factor raised for the length of the switch, then given back.
 */
let slowId = 0, slowWas = 1;
function activateWith(ws, win) {
    const st = St.Settings.get();
    if (slowId) GLib.Source.remove(slowId);
    else slowWas = st.slow_down_factor;
    st.slow_down_factor = slowWas * KIWI.slowdown;
    slowId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, KIWI.slowdownMs * slowWas, () => {
        slowId = 0;
        St.Settings.get().slow_down_factor = slowWas;
        return GLib.SOURCE_REMOVE;
    });
    const t = global.get_current_time();
    if (win && Main.wm._workspaceAnimation) Main.wm._workspaceAnimation.movingWindow = win;
    if (win) ws.activate_with_focus(win, t);
    else ws.activate(t);
}

function stopSlowdown() {
    if (!slowId) return;
    GLib.Source.remove(slowId);
    slowId = 0;
    St.Settings.get().slow_down_factor = slowWas;
}

const alive = ws => {
    const wm = global.workspace_manager;
    const i = ws?.index?.() ?? -1;
    return i >= 0 && i < wm.n_workspaces && wm.get_workspace_by_index(i) === ws;
};

/** Maximised both ways (Mutter 49+ has is_maximized(); older ones the two flags). */
const maximized = w => (typeof w.is_maximized === 'function' ? w.is_maximized() : (w.maximized_horizontally && w.maximized_vertically));

/**
 * A window that goes fullscreen (and, with the setting maximised-workspace, one that is maximised) gets a workspace of its own, right
 * after the one it came from; leaving fullscreen brings it back there and the extra workspace goes. Follows Kiwi is not Apple's "Move
 * Window to New Workspace" (kem-a/kiwi-kemma apps/moveFullscreenWindow.js, GPL-3.0-or-later): a window always leaves the first
 * workspace, elsewhere only when it has company; the workspaces slide (slowed) with the window held still; a window opening on a
 * fullscreen window's workspace goes to the one that window came from. A window the user moves to a workspace themselves stays
 * wherever they put it, maximised or not: nothing moves it again.
 */
let spacesNow = null;

/** `w` gets a workspace of its own while it is maximised, whatever maximized-workspace says (an app dropped mid-screen from the island). */
export function giveOwnSpace(w) { spacesNow?.giveSpace(w); }

export class WindowSpaces {
    constructor({disposer, settings}) {
        spacesNow = this;
        disposer.add(() => { if (spacesNow === this) spacesNow = null; });
        this._d = disposer;
        this._settings = settings;
        this._wins = new Map(); // window -> {timer, origin, space}
        this._sigs = new WindowSignals({onGone: w => this._gone(w)});
        this._drops = new Set();
        this._redirects = new Set();
        this._mutter = new Gio.Settings({schema_id: 'org.gnome.mutter'});
        this._dragged = null; // the window a move or resize drag holds
        this._ours = false; // a workspace change this module makes (any other one is the user's)
        this._d.connect(global.display, 'grab-op-begin', (_d, w) => { this._dragged = w; });
        this._d.connect(global.display, 'grab-op-end', () => { this._dragged = null; });
        this._d.connect(global.display, 'window-created', (_d, w) => { this._watch(w); this._redirect(w); });
        this._d.connect(settings, 'changed::maximized-workspace', () => { for (const w of this._wins.keys()) this._changed(w); });
        for (const a of global.get_window_actors()) this._watch(a.meta_window);
        this._d.add(() => {
            for (const s of this._wins.values()) this._stop(s);
            this._wins.clear();
            this._sigs.clear();
            for (const id of this._drops) GLib.Source.remove(id);
            this._drops.clear();
            for (const id of this._redirects) GLib.Source.remove(id);
            this._redirects.clear();
            stopSlowdown();
        });
    }

    giveSpace(w) {
        this._watch(w);
        const s = this._wins.get(w);
        if (!s) return;
        s.forced = true;
        this._changed(w);
    }

    /** The workspaces made for maximised or fullscreen windows. */
    get spaces() { return [...this._wins.values()].filter(s => s.space).map(s => s.space); }

    _watch(w) {
        if (!w || this._wins.has(w) || w.get_window_type() !== Meta.WindowType.NORMAL || w.skip_taskbar) return;
        // placed: the user moved it to a workspace themselves; from then on it stays wherever they put it
        const s = {timer: 0, origin: null, space: null, placed: false, shown: Boolean(w.get_compositor_private()?.mapped)};
        this._wins.set(w, s);
        const changed = () => this._changed(w);
        this._sigs.watch(w, {
            'notify::fullscreen': changed,
            'notify::maximized-vertically': changed,
            'notify::maximized-horizontally': changed,
            // Born maximised (Mutter maximises a new window nearly the size of the screen) or fullscreen: no notify comes, so it is
            // checked once it first shows
            'shown': () => { if (!s.shown) { s.shown = true; changed(); } },
            // Moved by the user off the workspace made for it (a shortcut, the overview, the window menu): it stays where it was put
            'workspace-changed': () => {
                if (!this._ours) { s.placed = true; this._stop(s); }
                const ws = w.get_workspace();
                if (!s.space || !ws || ws === s.space || w.is_on_all_workspaces()) return;
                const space = s.space;
                s.origin = s.space = null;
                this._drop(space);
            },
        });
    }

    _stop(s) {
        if (s.timer) GLib.Source.remove(s.timer);
        s.timer = 0;
    }

    /** `fn` after `ms` (Kiwi's fixed delays: the resize has played by then). */
    _after(s, ms, fn) {
        this._stop(s);
        s.timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
            s.timer = 0;
            fn();
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Windows that count as company on a workspace (only the primary monitor's when workspaces are only there). */
    _company(ws, w) {
        const primaryOnly = this._mutter.get_boolean('workspaces-only-on-primary');
        return ws.list_windows().filter(x => x !== w && !x.skip_taskbar && x.get_window_type() === Meta.WindowType.NORMAL &&
            !x.is_on_all_workspaces() && (!primaryOnly || x.is_on_primary_monitor()));
    }

    /** The window wants the screen to itself: fullscreen, or maximised while maximized-workspace is on (or given a space of its own). */
    _wants(w) {
        return w.is_fullscreen() || (maximized(w) && (this._wins.get(w)?.forced || this._settings.get_boolean('maximized-workspace')));
    }

    _changed(w) {
        const s = this._wins.get(w);
        if (!s) return;
        // Out or back once its resize has played: the window grows, then its workspace slides in (and the reverse)
        if (this._wants(w)) { if (!s.space) this._after(s, KIWI.isolateMs, () => this._isolate(w, s)); }
        else if (s.space) this._after(s, KIWI.restoreMs, () => this._return(w, s));
        else this._stop(s);
    }

    /** A new window opening on a fullscreen window's workspace goes to the workspace that window came from (Kiwi). */
    _redirect(w) {
        const id = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._redirects.delete(id);
            if (!w.get_compositor_private() || w.is_fullscreen() || w.skip_taskbar || w.get_window_type() !== Meta.WindowType.NORMAL) return GLib.SOURCE_REMOVE;
            const ws = w.get_workspace();
            const owner = [...this._wins.entries()].find(([o, x]) => o !== w && x.space && x.space === ws);
            if (owner && alive(owner[1].origin)) this._move(w, owner[1].origin);
            return GLib.SOURCE_REMOVE;
        });
        this._redirects.add(id);
    }

    /** Moves `w` as this module's own change (not one the user made). */
    _move(w, ws) {
        this._ours = true;
        try { w.change_workspace(ws); } finally { this._ours = false; }
    }

    _isolate(w, s) {
        if (!this._wants(w) || s.placed || s.space || w.is_on_all_workspaces() || Main.overview.visible) return;
        const origin = w.get_workspace();
        // Kiwi's rule: off the first workspace always (it stays clean), elsewhere only when the window has company; a window given a
        // space of its own always moves
        if (!origin || (!s.forced && origin.index() !== 0 && !this._company(origin, w).length)) return;
        const wm = global.workspace_manager;
        // The next workspace when it is empty (and not another window's), else a new one right after the origin
        const next = wm.get_workspace_by_index(origin.index() + 1);
        const free = next && !this._company(next, null).length && !this.spaces.includes(next);
        const space = free ? next : wm.append_new_workspace(false, global.get_current_time());
        if (!free) wm.reorder_workspace(space, origin.index() + 1);
        s.origin = origin;
        s.space = space;
        this._move(w, space);
        if (origin.active) activateWith(space, w);
    }

    _return(w, s) {
        if (this._wants(w)) return; // fullscreen again meanwhile: it stays
        const {origin, space} = s;
        s.origin = s.space = null;
        s.forced = false;
        const onSpace = alive(space) && space.active;
        if (alive(origin)) {
            if (w.get_workspace() === space) this._move(w, origin);
            if (onSpace) activateWith(origin, w);
        }
        this._drop(space);
    }

    _gone(w) {
        const s = this._wins.get(w);
        if (!s) return;
        this._stop(s);
        this._wins.delete(w);
        const {origin, space} = s;
        if (!space) return;
        // Closed while fullscreen: back to where it came from, the slide slowed (no window to hold)
        if (alive(space) && space.active && alive(origin)) activateWith(origin, null);
        this._drop(space);
    }

    /** The extra workspace goes once it is empty and no longer shown (after the slide away from it). */
    _drop(space) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, scaled(KIWI.slowdownMs * KIWI.slowdown) + 120, () => {
            if (alive(space) && space.active && !this._company(space, null).length) return GLib.SOURCE_CONTINUE; // still shown: later
            this._drops.delete(id);
            if (alive(space) && !space.active && !this._company(space, null).length && global.workspace_manager.n_workspaces > 1)
                global.workspace_manager.remove_workspace(space, global.get_current_time());
            return GLib.SOURCE_REMOVE;
        });
        this._drops.add(id);
    }
}
