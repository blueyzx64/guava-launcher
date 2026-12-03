import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';

import {fromOsd} from '../../model/pillPeeks.js';

const iconName = icon => (icon instanceof Gio.ThemedIcon ? icon.get_names()[0] : '') ?? '';

/**
 * Volume, brightness and keyboard-backlight indicators go to the pill instead of GNOME's OSD popup (on the primary monitor);
 * level-less indicators become a status. GNOME's show/showOne/showAll all end in _showOsdWindow, so that is the one hook.
 * `feed(monitorIndex)` returns the pill's feed when the pill is on that monitor, else null.
 */
export class OsdSource {
    constructor({disposer, feed}) {
        const inj = new InjectionManager();
        const mgr = Main.osdWindowManager;
        const toPill = (monitorIndex, icon, label, level, maxLevel) => {
            const f = feed(monitorIndex);
            if (!f) return false;
            const ev = fromOsd({iconName: iconName(icon), level: typeof level === 'number' ? level : null, maxLevel: maxLevel ?? 1, label: label ?? ''});
            if (!ev) return false;
            if (ev.type === 'osd') f.osd({...ev, gicon: icon}); else f.status(ev);
            return true;
        };
        if (typeof mgr._showOsdWindow === 'function') {
            // Several monitors get the same call (showAll): the pill takes the primary's, the others keep GNOME's popup
            inj.overrideMethod(mgr, '_showOsdWindow', original => function (monitorIndex, icon, label, level, maxLevel) {
                if (toPill(monitorIndex, icon, label, level, maxLevel)) { this._osdWindows[monitorIndex]?.cancel?.(); return undefined; }
                return original.call(this, monitorIndex, icon, label, level, maxLevel);
            });
        } else {
            inj.overrideMethod(mgr, 'show', original => function (monitorIndex, icon, label, level, maxLevel = 1) {
                if (toPill(monitorIndex, icon, label, level, maxLevel)) return undefined;
                return original.call(this, monitorIndex, icon, label, level, maxLevel);
            });
        }
        disposer.add(() => inj.clear());
    }
}
