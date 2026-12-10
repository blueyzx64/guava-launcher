import {fontSize} from '../model/typeScale.js';
import {ink, inkMode} from '../model/ink.js';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {ICON} from '../model/icons.js';
import {setGlass} from './glass/glassView.js';
import {icon} from './icon.js';

// Colours and states live in stylesheet.css (.gl-*); only sizes are set inline, so every button behaves the same.

const CENTER = Clutter.ActorAlign.CENTER;
export const MUTED = '#aeb7c0';
const PRESS = {control: 0.97, icon: 0.92, pill: 0.96};

export function text(str, {size = 14, weight = 400, color = '#f4f6f8', ellipsize = false, mono = false, tabular = false, extra = ''} = {}) {
    const l = new St.Label({text: str, y_align: CENTER,
        style: `font-size: ${fontSize(size)}; font-weight: ${weight}; color: ${ink(color)};${mono ? ' font-family: monospace;' : ''}${tabular ? ' font-feature-settings: "tnum";' : ''} ${extra}`});
    if (ellipsize) l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
}

export const hbox = (style = '') => new St.BoxLayout({style});
export const vbox = (style = '') => new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, style});

/** Buttons shrink a little while pressed (120 ms ease-out). */
export function pressable(b, scale = PRESS.control) {
    b.connect('notify::pressed', () => {
        b.set_pivot_point(0.5, 0.5);
        const s = b.pressed ? scale : 1;
        b.ease({scale_x: s, scale_y: s, duration: 120, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
    });
    return b;
}

/**
 * A round (or rounded) button with a glyph. Never stretches: a fill-aligned fixed-size button turns into an oval.
 * variant: 'soft', 'ghost' (no fill) or 'solid' (white).
 */
export function iconButton({glyph, size = 32, iconSize = 17, color = '#e1e6ea', radius = size / 2, variant = 'soft', label, onClick, tooltip}) {
    const b = new St.Button({style_class: `gl-btn gl-btn-${variant}`, can_focus: true, accessible_name: label,
        x_align: CENTER, y_align: CENTER, x_expand: false, y_expand: false,
        style: `width: ${size}px; height: ${size}px; border-radius: ${radius}px;`,
        child: icon(glyph, {size: iconSize, color, fill: true})});
    if (onClick) b.connect('clicked', onClick);
    if (tooltip) tooltip.attach(b, label);
    return pressable(b, variant === 'chip' ? PRESS.icon : PRESS.control);
}

/** The back button every card uses: to the search when the card was opened from it, else closes it (`to` overrides). */
function backButton(island, to) {
    return iconButton({glyph: ICON.back, size: 32, iconSize: 17, label: to?.label ?? island.backLabel, onClick: to?.onClick ?? (() => island.back())});
}

/** A card's header: back, the title, and something on the right. */
export function cardHead(island, title, {right = null, back} = {}) {
    const head = hbox('spacing: 10px; margin-bottom: 8px;');
    head.set_height(32);
    head.add_child(backButton(island, back));
    const t = text(title, {size: 15, weight: 600, ellipsize: true});
    t.x_expand = true;
    head.add_child(t);
    if (right) head.add_child(right);
    return head;
}

/** Marks an actor for the panel's entrance: `row` or `icon`; `i` is its place in the stagger. */
export function enters(actor, kind, i) {
    actor._in = {kind, i};
    return actor;
}

export function pillButton({label, h = 36, padX = 16, size = 14, color = '#f4f6f8', weight = 500, name, onClick}) {
    const b = new St.Button({style_class: 'gl-pill', label, can_focus: true, accessible_name: name ?? label,
        x_align: CENTER, y_align: CENTER, x_expand: false, y_expand: false,
        style: `height: ${h}px; padding: 0 ${padX}px; border-radius: ${h / 2}px; font-size: ${fontSize(size)}; font-weight: ${weight}; color: ${ink(color)};`});
    if (onClick) b.connect('clicked', onClick);
    return pressable(b, PRESS.pill);
}

/** A full-width list row. `selected` marks the keyboard choice. */
export function rowButton({h, radius = 12, child, name, onClick, selected = false}) {
    const b = new St.Button({style_class: `gl-row${selected ? ' gl-selected' : ''}`, can_focus: true, x_expand: true, accessible_name: name,
        style: `height: ${h}px; border-radius: ${radius}px;`, child});
    if (onClick) b.connect('clicked', onClick);
    return pressable(b);
}

/** mm:ss where each digit is a column of 0-9 that rolls to its value. `set(seconds)` rolls only the columns that change; minutes stop at 99. */
export function rollingDigits(seconds) {
    const H = 56;
    const row = new St.BoxLayout({x_align: Clutter.ActorAlign.CENTER, height: H, style: 'spacing: 0;'});
    const cols = [];
    const column = () => {
        const clip = new St.Widget({layout_manager: new Clutter.BinLayout(), clip_to_allocation: true, height: H});
        const strip = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, y_align: Clutter.ActorAlign.START});
        for (let n = 0; n < 10; n++) {
            const l = new St.Label({text: String(n), style_class: 'gl-digit', height: H});
            strip.add_child(l);
        }
        clip.add_child(strip);
        row.add_child(clip);
        cols.push({strip, n: -1});
    };
    column();
    column();
    row.add_child(new St.Label({text: ':', style_class: 'gl-digit gl-digit-colon', height: H}));
    column();
    column();
    row.set = (sec, animate = true) => {
        const s = Math.max(0, Math.round(sec)), m = Math.min(99, Math.floor(s / 60)), ss = s % 60;
        [Math.floor(m / 10), m % 10, Math.floor(ss / 10), ss % 10].forEach((n, i) => {
            const c = cols[i];
            if (c.n === n) return;
            c.n = n;
            if (animate) c.strip.ease({translation_y: -H * n, duration: 420, mode: Clutter.AnimationMode.EASE_OUT_BACK});
            else { c.strip.remove_all_transitions(); c.strip.translation_y = -H * n; }
        });
        row.accessible_name = `${m} minutes ${ss} seconds left`;
    };
    row.set(seconds, false);
    return row;
}

export function progress(fraction, color, {h = 6, track = 'rgba(255,255,255,0.2)'} = {}) {
    const bar = new St.Widget({x_expand: true, y_align: CENTER, height: h, style: `background-color: ${track}; border-radius: ${h / 2}px;`});
    const fill = new St.Widget({height: h, width: 0, style: `background-color: ${color}; border-radius: ${h / 2}px;`});
    bar.add_child(fill);
    let f = fraction;
    const clamp = v => Math.max(0, Math.min(1, v ?? 0));
    bar.connect('notify::width', () => { fill.remove_all_transitions(); fill.width = Math.round(clamp(f) * bar.width); });
    bar.setFraction = v => {
        f = v;
        fill.ease({width: Math.round(clamp(f) * bar.width), duration: 400, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    };
    return bar;
}

export function busyBar(color, {h = 5, track = 'rgba(255,255,255,0.2)'} = {}) {
    const bar = new St.Widget({x_expand: true, y_align: CENTER, height: h, clip_to_allocation: true, style: `background-color: ${track}; border-radius: ${h / 2}px;`});
    const seg = new St.Widget({height: h, style: `background-color: ${color}; border-radius: ${h / 2}px;`});
    bar.add_child(seg);
    bar.connect('notify::width', () => {
        const w = bar.width;
        if (!w) return;
        seg.remove_all_transitions();
        seg.width = Math.round(w * 0.3);
        seg.translation_x = -seg.width;
        seg.ease({translation_x: w, duration: 1400, repeatCount: -1, mode: Clutter.AnimationMode.EASE_IN_OUT_SINE});
    });
    return bar;
}

/** Hover tooltips for icon buttons: one label on `layer`, shown below the hovered button after a short wait. */
export class Tooltip {
    constructor(layer) {
        this._label = new St.Label({style_class: 'gl-tip', opacity: 0, visible: false, reactive: false});
        layer.add_child(this._label);
        this._timer = 0;
    }

    attach(button, label) {
        button.connect('notify::hover', () => (button.hover ? this._arm(button, label) : this._hide()));
        button.connect('destroy', () => this._hide());
    }

    _arm(button, label) {
        this._hide();
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 380, () => {
            this._timer = 0;
            if (!button.get_stage() || !button.hover) return GLib.SOURCE_REMOVE;
            const l = this._label;
            l.text = label;
            setGlass(l, inkMode());
            const [x, y] = button.get_transformed_position();
            const [, w] = l.get_preferred_width(-1);
            const parent = l.get_parent();
            const [px, py] = parent.get_transformed_position();
            l.set_position(Math.round(x - px + (button.width - w) / 2), Math.round(y - py + button.height + 8));
            l.visible = true;
            l.translation_y = -4;
            l.ease({opacity: 255, translation_y: 0, duration: 140, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
            return GLib.SOURCE_REMOVE;
        });
    }

    _hide() {
        if (this._timer) { GLib.Source.remove(this._timer); this._timer = 0; }
        const l = this._label;
        if (l.visible) l.ease({opacity: 0, duration: 90, onComplete: () => { l.visible = false; }});
    }

    destroy() {
        if (this._timer) GLib.Source.remove(this._timer);
        this._timer = 0;
    }
}

const SUPER = [Clutter.KEY_Super_L, Clutter.KEY_Super_R];

/**
 * Super inside `actor` while a panel holds its modal grab: no Super shortcut runs under the grab, Mutter keeps a lone Super's
 * release, and the input-source switcher may take Super+Space's Space. A lone tap runs `fn` once Super is no longer held (the
 * modifier state, checked each frame); Super+Space runs `onSpace` on the Space press or, when the switcher took it, on its release.
 */
export function onSuperTap(actor, fn, onSpace = null) {
    let held = false, used = false, poll = 0;
    const stop = () => { if (poll) GLib.Source.remove(poll); poll = 0; };
    const space = () => {
        if (!held || used || !onSpace) return false;
        used = true;
        onSpace();
        return true;
    };
    actor.connect('destroy', stop);
    // On the capture phase: GNOME 51.1's ClutterText no longer lets a modifier's press reach key-press-event
    const press = ev => {
        const k = ev.get_key_symbol();
        if (SUPER.includes(k)) {
            if (ev.get_flags() & Clutter.EventFlags.FLAG_REPEATED) return Clutter.EVENT_STOP;
            held = true;
            used = false;
            stop();
            let n = 0;
            // The release often goes to GNOME, not here: the modifier is watched, for 1.5 s at most (a longer hold is not a tap)
            poll = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, () => {
                const down = global.get_pointer()[2] & Clutter.ModifierType.MOD4_MASK;
                if (down && ++n < 50) return GLib.SOURCE_CONTINUE;
                poll = 0;
                const tap = held && !used && !down;
                held = false;
                if (tap) fn();
                return GLib.SOURCE_REMOVE;
            });
            return Clutter.EVENT_STOP;
        }
        if (!held) return Clutter.EVENT_PROPAGATE;
        if (k === Clutter.KEY_space) { space(); return Clutter.EVENT_STOP; }
        used = true; // Super+another key is a shortcut, not a tap
        return Clutter.EVENT_PROPAGATE;
    };
    const release = ev => {
        const k = ev.get_key_symbol();
        if (k === Clutter.KEY_space && held) { space(); return Clutter.EVENT_STOP; }
        return SUPER.includes(k) ? Clutter.EVENT_STOP : Clutter.EVENT_PROPAGATE;
    };
    actor.connect('captured-event', (_a, ev) => {
        const t = ev.type();
        if (t === Clutter.EventType.KEY_PRESS) return press(ev);
        if (t === Clutter.EventType.KEY_RELEASE) return release(ev);
        return Clutter.EVENT_PROPAGATE;
    });
}
