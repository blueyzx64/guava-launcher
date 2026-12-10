import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as Background from 'resource:///org/gnome/shell/ui/background.js';
import * as IbusCandidatePopup from 'resource:///org/gnome/shell/ui/ibusCandidatePopup.js';
import * as Keyboard from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as OsdMonitorLabeler from 'resource:///org/gnome/shell/ui/osdMonitorLabeler.js';
import * as OsdWindow from 'resource:///org/gnome/shell/ui/osdWindow.js';
import * as PadOsd from 'resource:///org/gnome/shell/ui/padOsd.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import * as CloseDialog from 'resource:///org/gnome/shell/ui/closeDialog.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {LensEffect, setGlass} from './glass/glassView.js';

const descendants = (actor, cls) => actor.get_children().flatMap(c => [...c.has_style_class_name?.(cls) ? [c] : [], ...descendants(c, cls)]);

/** Blur my Shell or a glass extension is drawing GNOME's surfaces: Guava leaves them alone (two effects would be stacked). */
export function otherGlass() {
    const m = Main.extensionManager;
    return m.getUuids().some(u => /blur-my-shell|liquid-glass/.test(u) && m.lookup(u)?.state === ExtensionState.ACTIVE);
}

/**
 * Liquid glass on GNOME's own surfaces (Guava's are dressed where they are built). Each is an St widget given the glass behind its own
 * box (glass/glassView.js setGlass) and the class gl-shell, under which the stylesheet clears its fill and inks its text. Surfaces that
 * GNOME makes on demand are dressed from the method that shows them. destroy() leaves every one as GNOME draws it.
 */
export class ShellGlass {
    constructor() {
        this._dressed = new Map();
        this._lenses = new Map(); // button on a glass (keyboard keys, keyboard light levels) -> its lens
        this._inj = new InjectionManager();
        this._signals = [];
        // For what GNOME draws without a widget of its own to dress (the keyboard's extra keys)
        Main.uiGroup.add_style_class_name('gl-shell-on');
        this._dress(Main.panel, {bar: true});
        this._menus();
        this._dialogs();
        this._popups();
        this._overview();
    }

    /**
     * The overview stands on the desktop's own wallpaper, blurred and dimmed, instead of GNOME's flat grey: wallpapers of its own
     * (a clone of the desktop's would be culled under a fullscreen window and show grey), so a live wallpaper keeps moving behind it.
     * Its surfaces stay as GNOME draws them (no glass), except Dash to Dock's docks, which live on the desktop too.
     */
    _overview() {
        const scale = St.ThemeContext.get_for_stage(global.stage).scale_factor;
        this._wall = new Meta.BackgroundGroup({reactive: false});
        this._wall.add_effect(new Shell.BlurEffect({radius: 60 * scale, brightness: 0.6}));
        Main.layoutManager.overviewGroup.insert_child_at_index(this._wall, 0);
        this._walls = [];
        const walls = () => {
            for (const w of this._walls) w.destroy();
            this._walls = Main.layoutManager.monitors.map(m => new Background.BackgroundManager({container: this._wall, monitorIndex: m.index}));
        };
        walls();
        this._connect(Main.layoutManager, 'monitors-changed', walls);
        for (const child of Main.uiGroup.get_children()) this._dock(child);
        this._connect(Main.uiGroup, 'child-added', (_group, child) => this._dock(child));
    }

    /** Switchers, pop-ups and on-screen tools. Banners and volume pop-ups are glass only when GNOME's own show (Guava's go to the island). */
    _popups() {
        // Alt+Tab, Ctrl+Alt+Tab, Super+P: dressed before show(), which ends (and destroys the popup) when the keys are already up
        this._before(SwitcherPopup.SwitcherPopup.prototype, 'show', p => this._dress(p._switcherList));
        this._after(OsdWindow.OsdWindow.prototype, 'show', osd => this._dress(osd._hbox));
        this._after(OsdMonitorLabeler.OsdMonitorLabeler.prototype, 'show', l => { for (const o of l._osdLabels) this._dress(o._label); });
        this._after(MessageTray.MessageTray.prototype, '_showNotification', tray => this._dress(tray._banner));
        this._after(IbusCandidatePopup.CandidatePopup.prototype, '_updateVisibility', p => this._dress(p.bin.get_child()));
        this._after(Keyboard.KeyboardManager.prototype, 'open', k => this._keyboard(k.keyboardActor));
        const shot = Main.screenshotUI;
        this._dress(shot?._panel);
        for (const a of shot?.get_children() ?? []) if (a.has_style_class_name?.('screenshot-ui-tooltip')) this._dress(a);
        // The tablet pad's overlay is made afresh each time and covers the screen
        this._connect(Main.uiGroup, 'child-added', (_g, a) => { if (a instanceof PadOsd.PadOsd) this._dress(a); });
    }

    /** Dialogs and prompts: appearance only, nothing touches their entries or signals. */
    _dialogs() {
        // Log out, passwords (polkit, keyring, network, disk), permissions, Run a command... are all ModalDialogs
        this._after(ModalDialog.ModalDialog.prototype, 'open', d => this._dress(d.dialogLayout._dialog));
        // "App is not responding" is a bare Dialog in the window's own actor
        this._after(CloseDialog.CloseDialog.prototype, '_initDialog', d => this._dress(d._dialog?._dialog));
    }

    /** Every popup menu (indicators, quick settings, desktop, window, app and text field menus) passes through PopupMenu.open. */
    _menus() {
        this._after(PopupMenu.PopupMenu.prototype, 'open', menu => this._dressMenu(menu));
        // The top bar's menus are dressed and styled ahead, while idle (shown and hidden again before a frame is drawn): GNOME styles
        // a menu when it first shows, and quick settings' 500 actors made its first opening stall
        const menus = Object.values(Main.panel.statusArea).map(item => item.menu).filter(m => m instanceof PopupMenu.PopupMenu);
        this._idle = GLib.timeout_add(GLib.PRIORITY_LOW, 3000, () => {
            const menu = menus.shift();
            if (!menu) { this._idle = 0; return GLib.SOURCE_REMOVE; }
            this._dressMenu(menu);
            const bp = menu.actor;
            if (!bp.visible) {
                bp.show();
                bp.get_preferred_size();
                bp.hide();
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _dressMenu(menu) {
        // GNOME's calendar menu is lent to the island, which is glass already
        if (menu.box.has_style_class_name('guava-datemenu')) return;
        this._dress(menu.box);
        if (menu !== Main.panel.statusArea.quickSettings?.menu || this._pages) return;
        this._undim(menu);
        // Quick settings' pages (network, power...) open over its tiles, each a card of its own; one added later is dressed as it comes
        this._pages = menu._overlay ?? menu.actor;
        for (const page of this._pages.get_children()) this._dressPage(page);
        this._connect(this._pages, 'child-added', (_o, page) => this._dressPage(page));
    }

    _dressPage(page) {
        for (const a of [page, ...descendants(page, 'quick-toggle-menu')]) {
            if (!a.has_style_class_name?.('quick-toggle-menu')) continue;
            this._dress(a, {deep: true}); // it lies over the tiles: blurred enough that they do not read through
            for (const level of descendants(a, 'keyboard-brightness-level')) {
                for (const button of descendants(level, 'button')) this._lens(button, a);
            }
        }
    }

    /**
     * Quick settings darkens itself behind an open page with an effect that draws the whole menu into a picture, pages and all:
     * the glass in it would stop following what is behind. A page's own deep blur sets it apart instead.
     */
    _undim(menu) {
        const dim = menu._dimEffect;
        if (!dim || this._dim) return;
        this._dim = [dim, dim.connect('notify::enabled', () => { if (dim.enabled) dim.enabled = false; })];
        dim.enabled = false;
    }

    _dress(actor, options) {
        if (!actor || this._dressed.has(actor)) return;
        setGlass(actor, 'dark', options);
        actor.add_style_class_name('gl-shell');
        this._dressed.set(actor, actor.connect('destroy', () => this._dressed.delete(actor)));
    }

    /** After `proto[name]` runs, `fn(instance)`. A method a later GNOME no longer has is skipped. */
    _after(proto, name, fn) {
        if (typeof proto?.[name] !== 'function') return;
        this._inj.overrideMethod(proto, name, orig => function (...args) {
            const result = orig.apply(this, args);
            fn(this);
            return result;
        });
    }

    _dock(actor) {
        if (actor.name !== 'dashtodockContainer') return;
        const find = a => a.has_style_class_name?.('dash-background') ? a : a.get_children().map(find).find(Boolean);
        this._dress(find(actor), {lens: true});
    }

    /** The on-screen keyboard is glass, and each key a lens on it. GNOME builds a layout whole before it adds it. */
    _keyboard(keyboard) {
        if (!keyboard || this._dressed.has(keyboard)) return;
        this._dress(keyboard);
        this._keys(keyboard, keyboard);
        const pages = keyboard._aspectContainer;
        if (pages) this._connect(pages, 'child-added', (_pages, layout) => this._keys(layout, keyboard));
        keyboard.connectObject('destroy', () => {
            this._signals = this._signals.filter(([object]) => object !== pages);
        }, this);
    }

    _keys(root, keyboard) {
        for (const key of descendants(root, 'keyboard-key')) this._lens(key, keyboard);
    }

    /** `button` is a lens on the glass `surface` it lies on. */
    _lens(button, surface) {
        if (this._lenses.has(button)) return;
        const effect = new LensEffect(surface);
        button.add_effect(effect);
        this._lenses.set(button, effect);
        button.connectObject('destroy', () => this._lenses.delete(button), this);
    }

    _before(proto, name, fn) {
        if (typeof proto?.[name] !== 'function') return;
        this._inj.overrideMethod(proto, name, orig => function (...args) {
            fn(this);
            return orig.apply(this, args);
        });
    }

    _connect(object, signal, fn) { this._signals.push([object, object.connect(signal, fn)]); }

    destroy() {
        if (this._idle) GLib.Source.remove(this._idle);
        this._inj.clear();
        for (const w of this._walls) w.destroy();
        this._wall.destroy();
        for (const [key, effect] of this._lenses) {
            key.disconnectObject(this);
            key.remove_effect(effect);
        }
        this._lenses.clear();
        for (const a of this._dressed.keys()) a.disconnectObject(this);
        for (const [object, id] of this._signals) object.disconnect(id);
        this._signals = [];
        if (this._dim) this._dim[0].disconnect(this._dim[1]);
        this._dim = null;
        for (const [actor, id] of this._dressed) {
            actor.disconnect(id);
            actor.remove_style_class_name('gl-shell');
            setGlass(actor, null);
        }
        this._dressed.clear();
        Main.uiGroup.remove_style_class_name('gl-shell-on');
    }
}
