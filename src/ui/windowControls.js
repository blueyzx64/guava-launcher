// SPDX-License-Identifier: GPL-3.0-or-later
// The managed block in the user's gtk.css follows Kiwi is not Apple (kem-a, https://github.com/kem-a/kiwi-kemma, apps/gtkThemeManager.js,
// GPL-3.0-or-later).
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {inkMode} from '../model/ink.js';
import {buttonsOn, gtkBlock, withBlock} from '../model/gtkCss.js';

/** Writes our block into ~/.config/gtk-{3,4}.0/gtk.css; an empty block takes it out. Runs never overlap. */
class GtkCss {
    constructor() { this._chain = Promise.resolve(); }

    write(blocks) {
        this._chain = this._chain.then(() => Promise.all([3, 4].map(v => this._file(v, blocks[v]).catch(e =>
            console.warn(`guava-launcher: gtk-${v}.0/gtk.css: ${e.message}`)))));
        return this._chain;
    }

    _file(version, block) {
        const file = Gio.File.new_for_path(GLib.build_filenamev([GLib.get_user_config_dir(), `gtk-${version}.0`, 'gtk.css']));
        return new Promise((resolve, reject) => {
            file.load_contents_async(null, (f, res) => {
                let original = '';
                try {
                    const [, bytes] = f.load_contents_finish(res);
                    original = new TextDecoder('utf-8', {fatal: true}).decode(bytes);
                } catch (e) {
                    if (!(e instanceof GLib.Error && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND))) { reject(e); return; }
                    if (!block) { resolve(); return; }
                }
                const next = withBlock(original, block);
                if (next === original) { resolve(); return; }
                try {
                    const link = original && f.query_info('standard::is-symlink', Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS, null).get_is_symlink();
                    if (!next.trim() && !link) { f.delete_async(GLib.PRIORITY_DEFAULT, null, (g, r) => { try { g.delete_finish(r); } catch { /* gone */ } resolve(); }); return; }
                    const dir = f.get_parent();
                    if (!dir.query_exists(null)) dir.make_directory_with_parents(null);
                } catch (e) { reject(e); return; }
                // No REPLACE_DESTINATION: a symlink stays a symlink
                f.replace_contents_bytes_async(new GLib.Bytes(new TextEncoder().encode(next)), null, false, Gio.FileCreateFlags.NONE, null,
                    (g, r) => { try { g.replace_contents_finish(r); resolve(); } catch (e) { reject(e); } });
            });
        });
    }
}

const maximized = w => (typeof w.is_maximized === 'function' ? w.is_maximized() : (w.maximized_horizontally && w.maximized_vertically));
const ICONS = {close: 'window-close-symbolic', minimize: 'window-minimize-symbolic', maximize: 'window-maximize-symbolic', restore: 'window-restore-symbolic'};
const MODES = [['always', 'Always'], ['maximized', 'Maximised windows only'], ['never', 'Never']];

/** The pill: GNOME's own bar button with the three window buttons in it; a secondary click opens its menu. */
const ControlsButton = GObject.registerClass({GTypeName: 'GuavaControlsButton'}, class ControlsButton extends PanelMenu.Button {
    _init(act) {
        super._init(0.5, 'Window controls', false);
        // GNOME 50's bar button opens its menu from a click gesture recognised on press, which took the buttons' own clicks: off, the
        // menu opens on a secondary click only (vfunc_event)
        this._clickGesture?.set_enabled(false);
        this.add_style_class_name('gl-controls');
        this.add_style_class_name('gl-bar-btn');
        this.y_expand = false;
        this.y_align = Clutter.ActorAlign.CENTER;
        this._row = new St.BoxLayout({style_class: 'gl-controls-row', y_align: Clutter.ActorAlign.CENTER});
        this.add_child(this._row);
        this.buttons = {};
        for (const kind of ['minimize', 'maximize', 'close']) {
            const b = new St.Button({style_class: 'gl-controls-button', can_focus: true, accessible_name: kind, y_align: Clutter.ActorAlign.CENTER,
                child: new St.Icon({icon_name: ICONS[kind], icon_size: 16})});
            b.connect('clicked', () => act(kind));
            this.buttons[kind] = b;
        }
    }

    order(side) {
        this._row.remove_all_children();
        for (const k of side === 'left' ? ['close', 'minimize', 'maximize'] : ['minimize', 'maximize', 'close']) this._row.add_child(this.buttons[k]);
    }

    vfunc_event(event) {
        const t = event.type();
        if ((t === Clutter.EventType.BUTTON_PRESS && event.get_button() === Clutter.BUTTON_SECONDARY) ||
            (t === Clutter.EventType.KEY_PRESS && event.get_key_symbol() === Clutter.KEY_Menu)) {
            this.menu.toggle();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    }
});

/**
 * The window controls pill, GNOME's own look, at the right end of the top bar by default. Setting window-controls:
 * always (for the focused window; maximised and fullscreen windows lose their own buttons), maximised windows only, or never. Its side
 * (window-controls-side) moves the windows' own buttons too: every window gets all three at that end, whatever the layout had; the
 * user's layout is kept in button-layout-lent and given back when Guava stops. A secondary click on the pill changes both.
 */
export class WindowControls {
    constructor({disposer, settings}) {
        this._d = disposer;
        this._settings = settings;
        this._css = new GtkCss();
        this._win = null;
        this._winIds = [];
        this._lastId = 0;
        this._button = null;
        this._wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.preferences'});
        disposer.connect(settings, 'changed::window-controls', () => { this._writeCss(); this._syncMenu(); this._sync(); });
        disposer.connect(settings, 'changed::sharp-windows', () => { this._writeCss(); this._corners?.setToggleState(settings.get_boolean('sharp-windows')); });
        disposer.connect(settings, 'changed::window-controls-side', () => { this._build(); this._layout(); });
        // Both after the controller's own handlers, which set the ink
        disposer.connect(settings, 'changed::liquid-glass', () => this._sync());
        disposer.connect(St.Settings.get(), 'notify::high-contrast', () => this._sync());
        disposer.connect(St.Settings.get(), 'notify::color-scheme', () => this._sync());
        disposer.connect(this._wm, 'changed::button-layout', () => this._layout());
        disposer.connect(global.display, 'notify::focus-window', () => this._follow());
        disposer.add(() => this._teardown());
        this._build();
        this._writeCss();
        this._layout();
        this._follow();
    }

    get _mode() { return this._settings.get_string('window-controls'); }
    get _side() { return this._settings.get_string('window-controls-side'); }

    /** Every window's buttons: all three, at the pill's end; the user's own layout kept to give back. */
    _layout() {
        if (this._done) return;
        const cur = this._wm.get_string('button-layout'), next = buttonsOn(cur, this._side);
        if (next === cur) return;
        if (!this._settings.get_string('button-layout-lent')) this._settings.set_string('button-layout-lent', cur);
        this._wm.set_string('button-layout', next);
    }

    _build() {
        this._unplace();
        const b = new ControlsButton(kind => this._act(kind));
        b.order(this._side);
        b.visible = false;
        const role = 'guava-window-controls';
        if (this._side === 'left') Main.panel.addToStatusArea(role, b, 0, 'left');
        else {
            const box = Main.panel._rightBox;
            Main.panel.addToStatusArea(role, b, box.get_n_children(), 'right');
            // Indicators added later go before it: the pill stays at the very end
            this._lastId = box.connect('child-added', (_b, a) => { if (a !== b.container) box.set_child_above_sibling(b.container, null); });
        }
        this._button = b;
        this._items = new Map();
        for (const [mode, label] of MODES) {
            const it = new PopupMenu.PopupMenuItem(label);
            it.connect('activate', () => this._settings.set_string('window-controls', mode));
            b.menu.addMenuItem(it);
            this._items.set(mode, it);
        }
        b.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        const side = new PopupMenu.PopupMenuItem(this._side === 'left' ? 'Move controls to the right' : 'Move controls to the left');
        side.connect('activate', () => this._settings.set_string('window-controls-side', this._side === 'left' ? 'right' : 'left'));
        b.menu.addMenuItem(side);
        this._corners = new PopupMenu.PopupSwitchMenuItem('Always square corners', this._settings.get_boolean('sharp-windows'));
        this._corners.connect('toggled', (_i, on) => this._settings.set_boolean('sharp-windows', on));
        b.menu.addMenuItem(this._corners);
        this._syncMenu();
        this._sync();
    }

    _unplace() {
        if (this._lastId) Main.panel._rightBox.disconnect(this._lastId);
        this._lastId = 0;
        this._button?.destroy();
        this._button = null;
        this._corners = null;
    }

    _syncMenu() {
        for (const [mode, it] of this._items ?? []) it.setOrnament(mode === this._mode ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE);
    }

    _writeCss() {
        const o = {maximized: this._mode !== 'never', fullscreen: this._mode !== 'never', sharp: this._settings.get_boolean('sharp-windows')};
        this._css.write({3: gtkBlock(3, o), 4: gtkBlock(4, o)});
    }

    _unfollow() {
        for (const id of this._winIds) this._win?.disconnect(id);
        this._winIds = [];
        this._win = null;
    }

    _follow() {
        const w = global.display.focus_window;
        if (w !== this._win) {
            this._unfollow();
            if (w && w.get_window_type() === Meta.WindowType.NORMAL) {
                this._win = w;
                const q = () => this._sync();
                this._winIds = ['notify::maximized-horizontally', 'notify::maximized-vertically', 'notify::fullscreen', 'notify::minimized']
                    .map(s => w.connect(s, q));
                this._winIds.push(w.connect('unmanaged', () => { this._unfollow(); this._sync(); }));
            }
        }
        this._sync();
    }

    /** The window the pill acts on now, or null. */
    get target() {
        const w = this._win, mode = this._mode;
        if (!w || w.minimized || mode === 'never') return null;
        if (mode === 'maximized' && !maximized(w) && !w.fullscreen) return null;
        return w;
    }

    _sync() {
        const b = this._button;
        if (!b) return;
        const w = this.target;
        b.visible = Boolean(w);
        // The pill is a wash and a hairline on the bar
        if (inkMode()) b.add_style_class_name('gl-glass'); else b.remove_style_class_name('gl-glass');
        if (w) b.buttons.maximize.child.icon_name = maximized(w) || w.fullscreen ? ICONS.restore : ICONS.maximize;
    }

    _act(kind) {
        const w = this.target;
        if (!w) return;
        if (kind === 'close') w.delete(global.get_current_time());
        else if (kind === 'minimize') w.minimize();
        else if (w.fullscreen) w.unmake_fullscreen();
        else if (maximized(w)) w.unmaximize();
        else w.maximize();
    }

    _teardown() {
        this._done = true;
        this._unfollow();
        this._unplace();
        this._css.write({3: '', 4: ''});
        const was = this._settings.get_string('button-layout-lent');
        if (!was) return;
        this._settings.set_string('button-layout-lent', '');
        this._wm.set_string('button-layout', was);
    }
}
