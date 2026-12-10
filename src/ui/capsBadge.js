// SPDX-License-Identifier: GPL-3.0-or-later
// The badge at the text cursor: the caret from the IBus panel service, else next to the pointer.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {getIBusManager} from 'resource:///org/gnome/shell/misc/ibusManager.js';

import {ink, inkMode} from '../model/ink.js';
import {setGlass} from './glass/glassView.js';
import {icon} from './icon.js';

const B = Object.freeze({caretGap: 3, pointer: {x: 14, y: 20}, margin: 4, inMs: 160, outMs: 260, showMs: 1400, idleMs: 2500, offMs: 700, fadeMs: 160});

/** Where the badge goes: under the caret (above it at the screen's bottom), else beside the pointer; kept on the monitor. */
export function placeBadge({caret, pointer, size, area}) {
    const cx = x => Math.round(Math.max(area.x + B.margin, Math.min(x, area.x + area.width - size.w - B.margin)));
    const cy = y => Math.round(Math.max(area.y + B.margin, Math.min(y, area.y + area.height - size.h - B.margin)));
    if (caret) {
        let y = caret.y + caret.height + B.caretGap;
        if (y + size.h > area.y + area.height - B.margin) y = caret.y - B.caretGap - size.h;
        return {x: cx(caret.x), y: cy(y)};
    }
    return {x: cx(pointer.x + B.pointer.x), y: cy(pointer.y + B.pointer.y)};
}

/**
 * Caps Lock at the text cursor (setting caps-badge, off by default; the island's Caps circle always says it): a small badge for a
 * moment when Caps Lock goes on, when you start typing after a pause and when a text field takes the cursor.
 * It is the Caps circle's glyph: green while Caps Lock is on; turned off, it turns white for a moment and goes.
 */
export class CapsBadge {
    constructor({disposer, settings}) {
        this._settings = settings;
        this._caret = null;
        this._lastMove = 0;
        this._hideId = 0;
        const seat = global.stage.get_context().get_backend().get_default_seat();
        this._keymap = seat.get_keymap?.() ?? null;
        // the circle's two glyphs (ui/pillBubbles.js), stacked: one fades into the other
        const glyphs = new St.Widget({layout_manager: new Clutter.BinLayout(), width: 16, height: 16}); // the glyphs fill it
        this._white = icon('caps', {size: 14, color: '#ffffff', fill: true});
        this._green = icon('caps', {size: 14, color: '#30d158', fill: true});
        glyphs.add_child(this._white);
        glyphs.add_child(this._green);
        this._badge = new St.Bin({style_class: 'gl-caps-badge', reactive: false, visible: false, opacity: 0, child: glyphs});
        Main.layoutManager.uiGroup.add_child(this._badge);
        disposer.add(() => {
            if (this._hideId) GLib.Source.remove(this._hideId);
            this._badge.destroy();
        });
        if (this._keymap) disposer.connect(this._keymap, 'state-changed', () => this._sync(true));
        try {
            disposer.connect(getIBusManager(), 'set-cursor-location', (_m, r) => this._caretAt(r));
        } catch { /* no IBus: beside the pointer, on Caps Lock only */ }
        disposer.connect(global.display, 'notify::focus-window', () => { this._caret = null; });
        this._on = this._capsOn();
    }

    _capsOn() { return Boolean(this._keymap?.get_caps_lock_state()); }

    _sync(changed) {
        const on = this._capsOn();
        if (on === this._on && changed) return;
        this._on = on;
        if (on) this._flash(); else this._off();
    }

    /** The glyph's colour: green with Caps Lock on, white once it is off. */
    _tint(on, delay = -1) {
        this._green.remove_all_transitions();
        if (delay < 0) { this._green.opacity = on ? 255 : 0; return; }
        this._green.ease({opacity: on ? 255 : 0, delay, duration: B.fadeMs, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    }

    /** Caps Lock went off: the badge (shown green again if it had gone) turns white, stays a moment and goes. */
    _off() {
        if (!this._settings.get_boolean('caps-badge') || Main.sessionMode.isLocked) { this._hide(); return; }
        const shown = this._badge.visible;
        if (!shown) this._tint(true);
        this._show(B.offMs + (shown ? 0 : B.inMs));
        this._tint(false, shown ? 0 : B.inMs);
    }

    /** A caret report: a text field took the cursor (the first one), or typing after a pause; both remind once. */
    _caretAt(r) {
        const ok = r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && (r.x || r.y || r.width || r.height);
        const first = !this._caret;
        this._caret = ok ? {x: r.x, y: r.y, width: r.width, height: r.height} : null;
        const t = GLib.get_monotonic_time() / 1000, idle = t - this._lastMove > B.idleMs;
        this._lastMove = t;
        if (!this._caret || !this._on) return;
        if (this._badge.visible) this._place();
        else if (first || idle) this._flash();
    }

    _flash() {
        if (!this._settings.get_boolean('caps-badge') || Main.sessionMode.isLocked) return;
        this._tint(true);
        this._show(B.showMs);
    }

    /** Shown for `ms`, then it fades. */
    _show(ms) {
        const b = this._badge;
        setGlass(b, inkMode());
        this._white.set_style(`color: ${inkMode() ? ink('#f4f6f8') : '#ffffff'};`);
        this._place();
        b.remove_all_transitions();
        if (!b.visible) { b.visible = true; b.set_pivot_point(0.5, 0.5); b.set_scale(0.86, 0.86); b.opacity = 0; }
        b.get_parent()?.set_child_above_sibling(b, null);
        b.ease({opacity: 255, scale_x: 1, scale_y: 1, duration: B.inMs, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        if (this._hideId) GLib.Source.remove(this._hideId);
        this._hideId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { this._hideId = 0; this._hide(); return GLib.SOURCE_REMOVE; });
    }

    _hide() {
        if (this._hideId) { GLib.Source.remove(this._hideId); this._hideId = 0; }
        const b = this._badge;
        if (!b.visible) return;
        b.remove_all_transitions();
        b.ease({opacity: 0, duration: B.outMs, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: () => { b.visible = false; }});
    }

    _place() {
        const [px, py] = global.get_pointer();
        const at = this._caret ?? {x: px, y: py};
        const m = Main.layoutManager.monitors.find(r => at.x >= r.x && at.y >= r.y && at.x < r.x + r.width && at.y < r.y + r.height) ??
            Main.layoutManager.primaryMonitor;
        const [, w] = this._badge.get_preferred_width(-1), [, h] = this._badge.get_preferred_height(w);
        const p = placeBadge({caret: this._caret, pointer: {x: px, y: py}, size: {w, h}, area: m});
        this._badge.set_position(p.x, p.y);
    }
}
