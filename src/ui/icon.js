import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import St from 'gi://St';

import {THEME_ICONS} from '../model/icons.js';
import {ink} from '../model/ink.js';

const ICONS_DIR = Gio.File.new_for_uri(import.meta.url).get_parent().get_child('icons');
const gicons = new Map();

/** The icon for a glyph (our own `guava-*` files sit in ui/icons). */
export function themeIcon(name) {
    const n = THEME_ICONS[name];
    if (!n) throw new RangeError(`unknown glyph: ${name}`);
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
 * An island icon, `size` px, centred in the actor (`fill: true` gives it a whole button).
 * The actor has `setColor(css)` for state changes (hover, toggled) and `setGlyph(name)` for a slot whose glyph changes.
 */
export function icon(name, {size = 16, color = '#f4f6f8', fill = false, ...rest} = {}) {
    const box = new St.Widget(fill
        ? {layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true, x_align: Clutter.ActorAlign.FILL, y_align: Clutter.ActorAlign.FILL, reactive: false, ...rest}
        : {layout_manager: new Clutter.BinLayout(), width: size, height: size, reactive: false, ...rest});
    let css = color && ink(color); // null: the colour comes from the stylesheet (items in the top bar)
    const image = new St.Icon({gicon: themeIcon(name), icon_size: size, x_expand: true, y_expand: true,
        x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, style: css ? `color: ${css};` : null});
    box.add_child(image);
    box.setColor = next => {
        const c = ink(next);
        if (c === css) return;
        css = c;
        image.set_style(`color: ${c};`);
    };
    box.setGlyph = next => { image.gicon = themeIcon(next); };
    return box;
}
