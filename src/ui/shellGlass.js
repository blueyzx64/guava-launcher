import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {ExtensionState} from 'resource:///org/gnome/shell/misc/extensionUtils.js';

import {setGlass} from './glass/glassView.js';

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
