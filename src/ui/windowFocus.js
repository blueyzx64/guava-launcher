import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {lend} from '../lib/lent.js';

/**
 * New windows open centred and take the focus. Mutter centres them itself (center-new-windows, set while the extension runs unless
 * the user set it); a window that asks for attention is brought forward instead of GNOME's "is ready" notice.
 */
export class WindowFocus {
    constructor({disposer, settings}) {
        lend(settings, disposer, 'org.gnome.mutter', 'center-new-windows', new GLib.Variant('b', true));
        // Mutter centres a new window but cascades the next ones of the same size 50 px down and right: each is re-centred in its
        // monitor's work area once shown (maximised, fullscreen and dialogs keep their place)
        let live = true;
        disposer.add(() => { live = false; });
        disposer.connect(global.display, 'window-created', (_d, w) => {
            if (w.get_window_type() !== Meta.WindowType.NORMAL || w.get_transient_for()) return;
            const id = w.connect('shown', () => {
                w.disconnect(id);
                if (!live) return;
                if (w.fullscreen || w.maximized_horizontally || w.maximized_vertically || w.is_maximized?.()) return;
                const r = w.get_frame_rect(), a = w.get_work_area_current_monitor();
                if (r.width < 1 || r.height < 1) return;
                const x = Math.round(a.x + (a.width - r.width) / 2), y = Math.round(a.y + (a.height - r.height) / 2);
                if (x !== r.x || y !== r.y) w.move_frame(true, Math.max(a.x, x), Math.max(a.y, y));
            });
        });
        const bring = (_d, w) => {
            if (!w || w.skip_taskbar || Main.overview.visible) return;
            const t = w.get_window_type();
            if (t !== Meta.WindowType.NORMAL && t !== Meta.WindowType.DIALOG && t !== Meta.WindowType.MODAL_DIALOG) return;
            Main.activateWindow(w);
        };
        // Only a window that asked to come forward: a window merely marked urgent (a chat's new message) never takes the keyboard
        disposer.connect(global.display, 'window-demands-attention', bring);
    }
}
