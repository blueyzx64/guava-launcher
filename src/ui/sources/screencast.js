import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {formatClock} from '../../model/activities.js';

const SAVED_NOTICE_MS = 6000; // GNOME's "Screencast recorded" banner after a stop is replaced by the pill's status

/**
 * Screen recording: while GNOME's screen recorder runs, a red bubble beside the pill whose card shows the time and
 * Stop; when it ends, the status "Recording saved to Videos" with its length. GNOME's own top-bar recording indicator is
 * hidden while the extension is on: the pill is where it shows.
 */
export class ScreencastSource {
    /** @param {{disposer, activities, onChange: () => void, feed: () => object|null}} o */
    constructor({disposer, activities, onChange, feed}) {
        this._d = disposer;
        this._act = activities;
        this._onChange = onChange;
        this._feed = feed;
        this._tick = 0;
        this._stoppedAt = 0;
        this._ui = Main.screenshotUI;
        disposer.add(() => this._stopTick());
        if (this._ui && 'screencast_in_progress' in this._ui) {
            disposer.connect(this._ui, 'notify::screencast-in-progress', () => this._sync());
            this._sync();
        }
        const ind = Main.panel.statusArea?.screenRecording;
        const box = ind?.container ?? null;
        if (box) {
            const hide = () => { if (box.visible) box.hide(); };
            hide();
            const id = box.connect('notify::visible', hide);
            // Handler first, then GNOME's indicator shows again while a recording runs (no source left behind after disable)
            disposer.add(() => {
                box.disconnect(id);
                box.visible = Boolean(this._ui?.screencast_in_progress);
            });
        }
    }

    get running() { return this._act.has('rec'); }

    stop() { this._ui?.stopScreencast?.().catch?.(e => console.warn(`guava-launcher: stop recording: ${e}`)); }

    /** True (once) for GNOME's banner that follows a stop: the pill already said it. */
    takeSavedNotice(n) {
        if (!this._stoppedAt || GLib.get_monotonic_time() / 1000 - this._stoppedAt > SAVED_NOTICE_MS) return false;
        if (!/screencast|recording/i.test(`${n.title ?? ''}`)) return false;
        this._stoppedAt = 0;
        return true;
    }

    _sync() {
        const on = Boolean(this._ui.screencast_in_progress);
        if (on && !this.running) {
            this._t0 = GLib.get_monotonic_time();
            this._act.start('rec', {seconds: 0});
            this._tick = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
                this._act.update('rec', {seconds: Math.round((GLib.get_monotonic_time() - this._t0) / 1e6)});
                this._onChange();
                return GLib.SOURCE_CONTINUE;
            });
            this._onChange();
        } else if (!on && this.running) {
            const secs = Math.round((GLib.get_monotonic_time() - this._t0) / 1e6);
            this._stopTick();
            this._act.end('rec');
            this._onChange();
            this._stoppedAt = GLib.get_monotonic_time() / 1000;
            this._feed()?.status({icon: 'rec', tint: '#ff453a', cat: 'Screen recording', text: 'Recording saved to Videos', right: formatClock(secs)});
        }
    }

    _stopTick() {
        if (this._tick) { GLib.Source.remove(this._tick); this._tick = 0; }
    }
}
