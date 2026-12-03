import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import {GLYPHS, THEME_ICONS} from '../model/icons.js';
import {parsePath} from '../model/svgPath.js';

const paths = new Map();

function commands(name) {
    let c = paths.get(name);
    if (!c) {
        const g = GLYPHS[name];
        if (!g) throw new RangeError(`unknown glyph: ${name}`);
        c = parsePath(g.d);
        paths.set(name, c);
    }
    return c;
}

/** '#rgb', '#rrggbb' or 'rgba(r, g, b, a)' to [r, g, b, a] in 0..1. */
function parseColor(css) {
    const s = css.trim();
    if (s.startsWith('#')) {
        const h = s.length === 4 ? s.slice(1).split('').map(x => x + x).join('') : s.slice(1, 7);
        return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16) / 255).concat(1);
    }
    const m = s.match(/rgba?\(([^)]+)\)/);
    if (!m) throw new RangeError(`bad colour: ${css}`);
    const v = m[1].split(',').map(Number);
    return [v[0] / 255, v[1] / 255, v[2] / 255, v[3] ?? 1];
}

const ICONS_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('icons');
const gicons = new Map();

/** The GNOME icon for a glyph (our own `guava-*` files sit in ui/icons), or null when GNOME has none. */
export function themeIcon(name) {
    const n = THEME_ICONS[name];
    if (!n) return null;
    let g = gicons.get(n);
    if (!g) {
        g = n.startsWith('guava-')
            ? new Gio.FileIcon({file: ICONS_DIR.get_child(`${n}-symbolic.svg`)})
            : new Gio.ThemedIcon({name: `${n}-symbolic`});
        gicons.set(n, g);
    }
    return g;
}

/**
 * An island icon: GNOME's own symbolic icon when the glyph has one (THEME_ICONS), so it matches Quick Settings, otherwise the
 * design's line icon drawn with Cairo. `size` px, centred in the actor (`fill: true` gives it a whole button).
 * The actor has `setColor(css)` for state changes (hover, toggled) and `setGlyph(name)` for a slot whose glyph changes.
 */
export function icon(name, {size = 16, color = '#f4f6f8', stroke, fill = false, ...rest} = {}) {
    const box = new St.Widget(fill
        ? {layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL, reactive: false, ...rest}
        : {layout_manager: new Clutter.BinLayout(), width: size, height: size, reactive: false, ...rest});
    let css = color, drawn = null;
    const themed = new St.Icon({icon_size: size, x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, style: `color: ${css};`});
    box.add_child(themed);
    const show = n => {
        if (!GLYPHS[n]) throw new RangeError(`unknown glyph: ${n}`);
        const g = themeIcon(n);
        if (g) {
            themed.gicon = g;
            themed.show();
            drawn?.hide();
        } else {
            if (!drawn) { drawn = lineIcon(n, {size, color: css, stroke, fill: true}); box.add_child(drawn); } else drawn.setGlyph(n);
            drawn.show();
            themed.hide();
        }
    };
    show(name);
    box.setColor = c => {
        if (c === css) return;
        css = c;
        themed.set_style(`color: ${c};`);
        drawn?.setColor(c);
    };
    box.setGlyph = show;
    return box;
}

/**
 * One of the design's line icons, drawn with Cairo so it stays crisp at any size and takes any colour.
 * The glyph is `size` px and always drawn in the exact centre of the actor's allocation, so an icon given a
 * whole button (`fill: true`) is centred by drawing, not by layout rounding (no half-pixel drift at 125 %).
 * The actor has `setColor(css)` for state changes (hover, toggled).
 */
function lineIcon(name, {size = 16, color = '#f4f6f8', stroke, fill = false, ...rest} = {}) {
    let g = GLYPHS[name];
    let cmds = commands(name);
    const area = new St.DrawingArea(fill
        ? {x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL, reactive: false, ...rest}
        : {width: size, height: size, reactive: false, ...rest});
    let rgba = parseColor(color);
    area.connect('repaint', a => {
        const cr = a.get_context();
        const [w, h] = a.get_surface_size();
        // surface px per logical px (the surface follows the monitor scale)
        const k = w / Math.max(1, a.width);
        const px = size * k;
        cr.translate((w - px) / 2, (h - px) / 2);
        cr.scale(px / 24, px / 24);
        for (const c of cmds) {
            if (c[0] === 'M') cr.moveTo(c[1], c[2]);
            else if (c[0] === 'L') cr.lineTo(c[1], c[2]);
            else if (c[0] === 'C') cr.curveTo(c[1], c[2], c[3], c[4], c[5], c[6]);
            else cr.closePath();
        }
        cr.setSourceRGBA(...rgba);
        if (g.fill) {
            cr.fill();
        } else {
            // GNOME's symbolic icons keep a constant ~1.75 px line whatever their size: ours do the same, to match Quick Settings;
            // a glyph's own `w` keeps its weight relative to the 1.8 default
            const unit = Math.max(1.6, 1.75 * 24 / size) / 1.8;
            cr.setLineWidth(stroke ?? (g.w ?? 1.8) * unit);
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            cr.stroke();
        }
        cr.$dispose();
    });
    area.setColor = css => { rgba = parseColor(css); area.queue_repaint(); };
    // For a slot that shows different glyphs over time (the stack's card tiles): one actor, redrawn when the glyph changes
    area.setGlyph = next => {
        if (!GLYPHS[next]) throw new RangeError(`unknown glyph: ${next}`);
        g = GLYPHS[next];
        cmds = commands(next);
        area.queue_repaint();
    };
    return area;
}
