import Gio from 'gi://Gio';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import {ControlsState} from 'resource:///org/gnome/shell/ui/overviewControls.js';

const KEYS = 'org.gnome.shell.keybindings';

/**
 * GNOME's applications grid is off: the island has All apps. The dash's Show Apps button hides, the second swipe up
 * stops at the window picker, Super+Up past it does too, and Show Apps (Super+A, Main.overview.showApps) opens the island's All apps.
 */
export class AppGridOff {
    constructor({disposer, toApps}) {
        const controls = Main.overview._overview?.controls;
        if (!controls) { console.warn('guava-launcher: no overview controls; the app grid stays'); return; }
        const btn = controls.dash?.showAppsButton, holder = btn?.get_parent?.();
        // Not hidden: the dash's background takes its height from the Show Apps icon (hidden, the dash fell apart into one blob per
        // icon). It stays laid out, zero wide, invisible and out of reach
        const was = {hr: holder?.reactive, br: btn?.reactive};
        if (holder) { holder.opacity = 0; holder.set_width(0); holder.reactive = false; }
        if (btn) btn.reactive = false;

        const origBegin = controls.gestureBegin, origShift = controls._shiftState, origShowApps = Main.overview.showApps;
        controls.gestureBegin = function (tracker) {
            const confirm = tracker.confirmSwipe;
            tracker.confirmSwipe = (dist, points, progress, cancel) =>
                confirm.call(tracker, dist, points.filter(p => p < ControlsState.APP_GRID), Math.min(progress, ControlsState.WINDOW_PICKER),
                    Math.min(cancel, ControlsState.WINDOW_PICKER));
            try { origBegin.call(this, tracker); } finally { tracker.confirmSwipe = confirm; }
        };
        controls._shiftState = function (dir) {
            const {finalState} = this._stateAdjustment.getStateTransitionParams();
            if (dir === Meta.MotionDirection.UP && finalState >= ControlsState.WINDOW_PICKER) return;
            origShift.call(this, dir);
        };
        Main.overview.showApps = () => toApps();

        const rebind = handler => {
            Main.wm.removeKeybinding('toggle-application-view');
            Main.wm.addKeybinding('toggle-application-view', new Gio.Settings({schema_id: KEYS}), Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
                Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW, handler);
        };
        rebind(() => toApps());

        disposer.add(() => {
            controls.gestureBegin = origBegin;
            controls._shiftState = origShift;
            Main.overview.showApps = origShowApps;
            rebind(controls._toggleAppsPage.bind(controls));
            if (holder) { holder.opacity = 255; holder.set_width(-1); holder.reactive = was.hr; }
            if (btn) btn.reactive = was.br;
        });
    }
}
