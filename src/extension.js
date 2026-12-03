import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {Controller} from './controller.js';

export default class GuavaLauncher extends Extension {
    enable() {
        this._controller = new Controller(this);
        this._controller.enable();
    }

    // Must stay synchronous: GNOME 51 rejects an async disable().
    disable() {
        this._controller?.disable();
        this._controller = null;
    }
}
