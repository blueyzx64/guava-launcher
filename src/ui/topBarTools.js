import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

import {ICON} from '../model/icons.js';
import {icon} from './icon.js';

let iconTheme = null;
// Filled 16 px symbolic icons for the tools GNOME has no icon for (ui/icons)
const ICONS_DIR = GLib.build_filenamev([GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'icons']);
const ownIcon = name => Gio.FileIcon.new(Gio.File.new_for_path(GLib.build_filenamev([ICONS_DIR, `${name}.svg`])));

const ToolButton = GObject.registerClass({GTypeName: 'GuavaToolButton'}, class ToolButton extends PanelMenu.Button {
    _init(name, glyph, themed, run) {
        super._init(0.5, name, true);
        this.accessible_name = name;
        // As tall as the island, centred in the bar with it
        this.add_style_class_name('gl-bar-btn');
        this.y_expand = false;
        this.y_align = Clutter.ActorAlign.CENTER;
        // GNOME's own symbolic icon where it has one, else our line drawing at the same size
        const own = themed?.startsWith('guava-');
        const named = own || (themed && (iconTheme ??= St.IconTheme.new()).has_icon(themed));
        this.add_child(named ? new St.Icon({...own ? {gicon: ownIcon(themed)} : {icon_name: themed}, style_class: 'system-status-icon', y_align: Clutter.ActorAlign.CENTER})
            : icon(glyph, {size: 16, color: '#ffffff', y_align: Clutter.ActorAlign.CENTER}));
        this._run = run;
    }

    vfunc_event(event) {
        const t = event.type();
        // A plain button: it runs on primary release over it, a touch end, or Enter/Space
        if ((t === Clutter.EventType.BUTTON_RELEASE && event.get_button() === Clutter.BUTTON_PRIMARY && this.has_pointer) || t === Clutter.EventType.TOUCH_END ||
            (t === Clutter.EventType.KEY_PRESS && [Clutter.KEY_Return, Clutter.KEY_KP_Enter, Clutter.KEY_space].includes(event.get_key_symbol()))) {
            this._run();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }
});

/** Every shortcut the bar can carry, in their order; setting bar-tools lists the ones shown. */
export const BAR_TOOLS = Object.freeze([
    ['picker', 'Colour picker', ICON.color, 'color-select-symbolic'],
    ['ruler', 'Screen ruler', ICON.ruler, 'guava-ruler-symbolic'],
    ['ocr', 'Text capture (OCR)', ICON.ocr, 'guava-text-capture-symbolic'],
    ['clipboard', 'Clipboard', ICON.clipboard, 'edit-paste-symbolic'],
    ['desktop', 'Show desktop', ICON.desktop, 'video-display-symbolic'], // GNOME's user-desktop is a folder
    ['screenshot', 'Screenshot', ICON.screenshot, 'camera-photo-symbolic'],
]);

/** The shortcuts on the right of the top bar, before quick settings, each shown or not by the setting bar-tools. */
export class TopBarTools {
    /** @param {{disposer, settings, run: Record<string, () => void>, desktopOn: () => boolean}} o */
    constructor({disposer, settings, run, desktopOn}) {
        this._settings = settings;
        this._run = run;
        this._desktopOn = desktopOn;
        this._buttons = new Map();
        disposer.connect(settings, 'changed::bar-tools', () => this._build());
        disposer.connect(settings, 'changed::screen-ruler', () => this._build());
        disposer.add(() => { this._clear(); iconTheme = null; });
        this._build();
    }

    _clear() {
        for (const b of this._buttons.values()) b.destroy();
        this._buttons.clear();
    }

    _build() {
        this._clear();
        const on = new Set(this._settings.get_strv('bar-tools'));
        if (!this._settings.get_boolean('screen-ruler')) on.delete('ruler');
        const box = Main.panel._rightBox;
        let at = box.get_children().indexOf(Main.panel.statusArea.quickSettings?.container);
        if (at < 0) at = 0;
        for (const [key, name, glyph, themed] of BAR_TOOLS) {
            if (!on.has(key) || !this._run[key]) continue;
            const b = new ToolButton(name, glyph, themed, this._run[key]);
            Main.panel.addToStatusArea(`guava-tool-${key}`, b, at++, 'right');
            this._buttons.set(key, b);
        }
        this.sync();
    }

    sync() {
        const b = this._buttons.get('desktop');
        if (!b) return;
        if (this._desktopOn()) b.add_style_pseudo_class('checked');
        else b.remove_style_pseudo_class('checked');
    }
}
