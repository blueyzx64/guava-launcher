import St from 'gi://St';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Controller} from './controller.js';

export default class GuavaLauncher extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._modeId = Main.sessionMode.connect('updated', () => this._sync());
        this._sync();
    }

    /**
     * Unlocked, the whole launcher runs. Locked, the launcher is taken down and only a style class is left, so that the lock
     * screen's cards and password field are glass too (stylesheet .gl-lock-on): no signals, no keyboard handling, no overrides.
     */
    _sync() {
        const locked = Main.sessionMode.currentMode === 'unlock-dialog';
        if (locked) {
            this._controller?.disable();
            this._controller = null;
        } else if (!this._controller) {
            this._controller = new Controller(this);
            this._controller.enable();
        }
        if (locked && this._settings.get_boolean('liquid-glass') && !St.Settings.get().high_contrast)
            Main.uiGroup.add_style_class_name('gl-lock-on');
        else
            Main.uiGroup.remove_style_class_name('gl-lock-on');
    }

    // Must stay synchronous: GNOME 51 rejects an async disable().
    // session-modes includes unlock-dialog only for the glass look of the lock screen (see _sync).
    disable() {
        Main.sessionMode.disconnect(this._modeId);
        Main.uiGroup.remove_style_class_name('gl-lock-on');
        this._controller?.disable();
        this._controller = null;
        this._settings = null;
    }
}
