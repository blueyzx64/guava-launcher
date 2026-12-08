import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as IbusCandidatePopup from 'resource:///org/gnome/shell/ui/ibusCandidatePopup.js';
import * as Keyboard from 'resource:///org/gnome/shell/ui/keyboard.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';
import * as OsdMonitorLabeler from 'resource:///org/gnome/shell/ui/osdMonitorLabeler.js';
import * as OsdWindow from 'resource:///org/gnome/shell/ui/osdWindow.js';
import * as PadOsd from 'resource:///org/gnome/shell/ui/padOsd.js';
import * as SwitcherPopup from 'resource:///org/gnome/shell/ui/switcherPopup.js';
import * as AppDisplay from 'resource:///org/gnome/shell/ui/appDisplay.js';
import * as Search from 'resource:///org/gnome/shell/ui/search.js';
import * as WindowPreview from 'resource:///org/gnome/shell/ui/windowPreview.js';
import * as CloseDialog from 'resource:///org/gnome/shell/ui/closeDialog.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {LensEffect, setGlass} from './glass/glassView.js';
import {flexOn, materialize, settle} from './glass/motion.js';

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
    /** @param {'dark'|'light'} mode */
    constructor(mode) {
        this._mode = mode;
        this._dressed = new Map();
        this._lenses = new Map(); // keyboard key -> its lens // actor -> its destroy handler
        this._flexed = new Map(); // surface whose buttons give under a press -> its undo
        this._inj = new InjectionManager();
        this._signals = [];
        // For what GNOME draws without a widget of its own to dress (the keyboard's extra keys)
        this._root = ['gl-shell-on', ...mode === 'light' ? ['gl-shell-light'] : []];
        for (const c of this._root) Main.uiGroup.add_style_class_name(c);
        this._dress(Main.panel, {bar: true});
        this._menus();
        this._dialogs();
        this._popups();
        this._overview();
    }

    /** The overview: search entry and result cards, the docks, workspace thumbnails, app folders, window titles. */
    _overview() {
        const controls = Main.overview._overview?.controls;
        this._dress(Main.overview.searchEntry);
        // GNOME's dash, and Dash to Dock's docks, which it makes anew as it likes (they are only restyled, never reconfigured)
        this._dress(Main.overview.dash?._background, {lens: true});
        for (const child of Main.uiGroup.get_children()) this._dock(child);
        this._connect(Main.uiGroup, 'child-added', (_group, child) => this._dock(child));
        this._dress(controls?._thumbnailsBox);
        this._after(Search.ListSearchResults.prototype, 'updateSearch', r => this._dress(r._container));
        this._after(AppDisplay.AppFolderDialog.prototype, 'popup', d => this._dress(d._viewBox));
        this._after(WindowPreview.WindowPreview.prototype, 'showOverlay', w => {
            this._dress(w._title);
            this._dress(w._closeButton);
        });
    }

    /** Switchers, pop-ups and on-screen tools. Banners and volume pop-ups are glass only when GNOME's own show (Guava's go to the island). */
    _popups() {
        // Alt+Tab, Ctrl+Alt+Tab, Super+P: dressed before show(), which ends (and destroys the popup) when the keys are already up
        this._before(SwitcherPopup.SwitcherPopup.prototype, 'show', p => this._dress(p._switcherList));
        this._after(OsdWindow.OsdWindow.prototype, 'show', (osd, wasUp) => {
            this._dress(osd._hbox);
            if (!wasUp) materialize(osd._hbox, [0.5, 1]);
        }, osd => osd.visible);
        // The switcher only appears after GNOME's delay
        this._after(SwitcherPopup.SwitcherPopup.prototype, '_showImmediately', (p, wasUp) => {
            if (!wasUp && p.opacity) materialize(p._switcherList);
        }, p => p.opacity > 0);
        this._after(OsdMonitorLabeler.OsdMonitorLabeler.prototype, 'show', l => { for (const o of l._osdLabels) this._dress(o._label); });
        this._after(MessageTray.MessageTray.prototype, '_showNotification', tray => {
            this._dress(tray._banner);
            materialize(tray._banner, [0.5, 0]);
        });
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
        this._after(ModalDialog.ModalDialog.prototype, 'open', (d, wasUp) => {
            this._dress(d.dialogLayout._dialog);
            this._flex(d.dialogLayout._dialog);
            if (!wasUp) materialize(d.dialogLayout._dialog);
        }, d => d.state === ModalDialog.State.OPENED || d.state === ModalDialog.State.OPENING);
        // "App is not responding" is a bare Dialog in the window's own actor
        this._after(CloseDialog.CloseDialog.prototype, '_initDialog', d => this._dress(d._dialog?._dialog));
    }

    /** Every popup menu (indicators, quick settings, desktop, window, app and text field menus) passes through PopupMenu.open. */
    _menus() {
        this._after(PopupMenu.PopupMenu.prototype, 'open', (menu, wasOpen) => {
            // GNOME's calendar menu is lent to the island, which is glass already
            if (menu.box.has_style_class_name('guava-datemenu')) return;
            this._dress(menu.box);
            this._flex(menu.box);
            // It grows out of the side its button is on
            if (!wasOpen && menu.isOpen) {
                const [x] = menu.sourceActor.get_transformed_position(), at = x / global.stage.width;
                // The whole BoxPointer is scaled: quick settings places its pages by measuring from inside it, and a scale inside
                // would be measured with it
                materialize(menu.actor, [at > 0.66 ? 1 : at < 0.33 ? 0 : 0.5, 0], menu.box);
            }
            // Quick settings' pages (network, power...) open over its tiles, each a card of its own
            if (menu !== Main.panel.statusArea.quickSettings?.menu) return;
            this._undim(menu);
            for (const a of descendants(menu.actor, 'quick-toggle-menu')) {
                this._dress(a, {deep: true}); // it lies over the tiles: blurred enough that they do not read through
                this._flex(a);
            }
        }, menu => menu.isOpen);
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

    _flex(actor) {
        if (this._dressed.has(actor) && !this._flexed.has(actor)) this._flexed.set(actor, flexOn(actor));
    }

    _dress(actor, options) {
        if (!actor || this._dressed.has(actor)) return;
        setGlass(actor, this._mode, options);
        actor.add_style_class_name('gl-shell');
        this._dressed.set(actor, actor.connect('destroy', () => {
            this._dressed.delete(actor);
            this._flexed.delete(actor);
        }));
    }

    /** After `proto[name]` runs, `fn(instance, before(instance) from ahead of it)`. A method a later GNOME no longer has is skipped. */
    _after(proto, name, fn, before = () => undefined) {
        if (typeof proto?.[name] !== 'function') return;
        this._inj.overrideMethod(proto, name, orig => function (...args) {
            const was = before(this);
            const result = orig.apply(this, args);
            fn(this, was);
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
        for (const key of descendants(root, 'keyboard-key')) {
            if (this._lenses.has(key)) continue;
            const effect = new LensEffect(keyboard, this._mode);
            key.add_effect(effect);
            this._lenses.set(key, effect);
            key.connectObject('destroy', () => this._lenses.delete(key), this);
        }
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
        this._inj.clear();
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
        for (const undo of this._flexed.values()) undo();
        this._flexed.clear();
        for (const [actor, id] of this._dressed) {
            actor.disconnect(id);
            settle(actor);
            actor.remove_style_class_name('gl-shell');
            setGlass(actor, null);
        }
        this._dressed.clear();
        for (const c of this._root) Main.uiGroup.remove_style_class_name(c);
    }
}
