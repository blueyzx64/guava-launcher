import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * Our keyboard shortcuts (the settings' *-shortcut keys) and the Super tap. A held shortcut fires once. `handlers` maps a settings key
 * to its action; `superTap` runs on a tap of Super while the 'super-opens-search' setting is on.
 */
export class Shortcuts {
    constructor({disposer, settings, handlers, superTap}) {
        this._d = disposer;
        this._settings = settings;
        this._superTap = superTap;
        this._claim('overview-shortcut');
        for (const [key, fn] of Object.entries(handlers)) {
            Main.wm.addKeybinding(key, settings, Meta.KeyBindingFlags.IGNORE_AUTOREPEAT, Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, fn);
            this._d.add(() => Main.wm.removeKeybinding(key));
        }
        this._d.connect(settings, 'changed::super-opens-search', () => this._bindSuper());
        this._d.add(() => { this._superOff?.(); this._superOff = null; });
        this._bindSuper();
    }

    /**
     * Mutter keeps one binding per key combination, and which one wins is not stable between sessions: GNOME's switch-input-source has
     * <Super>space too. While Guava runs, our combination leaves that list (Shift+Super+Space and the layout key still switch); when
     * Guava stops, what was taken goes back. What a session that ended without disable() took is given back first, so the user's layout
     * shortcut can never stay lost (the record lives in our settings).
     */
    _claim(key) {
        const norm = a => a.toLowerCase().replace(/\s+/g, '');
        const wm = new Gio.Settings({schema_id: 'org.gnome.desktop.wm.keybindings'});
        const giveBack = taken => {
            const now = wm.get_strv('switch-input-source');
            const back = taken.filter(a => !now.includes(a));
            if (back.length) wm.set_strv('switch-input-source', [...back, ...now]);
        };
        const stale = this._settings.get_strv('claimed-input-source');
        if (stale.length) { giveBack(stale); this._settings.set_strv('claimed-input-source', []); }
        const ours = this._settings.get_strv(key).map(norm);
        const list = wm.get_strv('switch-input-source');
        const taken = list.filter(a => ours.includes(norm(a)));
        if (!taken.length) return;
        this._settings.set_strv('claimed-input-source', taken);
        wm.set_strv('switch-input-source', list.filter(a => !taken.includes(a)));
        this._d.add(() => { giveBack(taken); this._settings.set_strv('claimed-input-source', []); });
    }

    /** Super taps: only the Shell's own (oldest) 'overlay-key' handler is blocked, never a *_matched call that would hit other extensions. */
    _bindSuper() {
        this._superOff?.();
        this._superOff = null;
        if (!this._settings.get_boolean('super-opens-search')) return;
        const dpy = global.display;
        const stock = GObject.signal_handler_find(dpy, {signalId: 'overlay-key'});
        if (!stock) { console.warn("guava-launcher: the Shell's 'overlay-key' handler was not found"); return; }
        GObject.signal_handler_block(dpy, stock);
        const id = dpy.connect('overlay-key', () => this._superTap());
        this._superOff = () => {
            dpy.disconnect(id);
            if (GObject.signal_handler_is_connected(dpy, stock)) GObject.signal_handler_unblock(dpy, stock);
        };
    }
}
