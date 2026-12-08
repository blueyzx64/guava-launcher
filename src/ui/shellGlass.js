import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as CloseDialog from 'resource:///org/gnome/shell/ui/closeDialog.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {setGlass} from './glass/glassView.js';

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
        this._dressed = new Map(); // actor -> its destroy handler
        this._inj = new InjectionManager();
        this._dress(Main.panel, {bar: true});
        this._menus();
        this._dialogs();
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
        this._after(PopupMenu.PopupMenu.prototype, 'open', menu => {
            // GNOME's calendar menu is lent to the island, which is glass already
            if (menu.box.has_style_class_name('guava-datemenu')) return;
            this._dress(menu.box);
            // Quick settings' pages (network, power...) open over its tiles, each a card of its own
            if (menu === Main.panel.statusArea.quickSettings?.menu) for (const a of descendants(menu.actor, 'quick-toggle-menu')) this._dress(a);
        });
    }

    _dress(actor, o) {
        if (!actor || this._dressed.has(actor)) return;
        setGlass(actor, this._mode, o);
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

    destroy() {
        this._inj.clear();
        for (const [actor, id] of this._dressed) {
            actor.disconnect(id);
            actor.remove_style_class_name('gl-shell');
            setGlass(actor, null);
        }
        this._dressed.clear();
    }
}
