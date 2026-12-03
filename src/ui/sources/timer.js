import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {timerDoneAlert} from '../../model/pillPeeks.js';

/** A countdown timer activity. Ticks once a second while running; when it runs out the pill shows a pinned 'Timer done' alert. */
export class TimerSource {
    constructor({disposer, activities, onChange, feed}) {
        this._feed = feed ?? (() => null);
        this._d = disposer;
        this._act = activities;
        this._onChange = onChange;
        this._tick = 0;
        this._d.add(() => this._stopTick());
    }

    start(seconds) {
        this._end = GLib.get_monotonic_time() + seconds * 1e6;
        this._total = seconds;
        this._act.start('timer', {remaining: seconds, total: seconds, running: true});
        this._stopTick();
        this._tick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => this._step());
        this._onChange();
    }

    /** Pause or go on. */
    toggle() {
        const d = this._act.data('timer');
        if (!d) return;
        if (d.running) {
            this._stopTick();
            this._act.update('timer', {running: false, remaining: this._left()});
        } else {
            this._end = GLib.get_monotonic_time() + d.remaining * 1e6;
            this._act.update('timer', {running: true});
            this._tick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => this._step());
        }
        this._onChange();
    }

    /** A minute more or less (never below a second). */
    add(seconds) {
        const d = this._act.data('timer');
        if (!d) return;
        const left = Math.max(1, (d.running ? this._left() : d.remaining) + seconds);
        this._end = GLib.get_monotonic_time() + left * 1e6;
        this._act.update('timer', {remaining: left});
        this._onChange();
    }

    _left() { return Math.max(0, Math.round((this._end - GLib.get_monotonic_time()) / 1e6)); }

    cancel() {
        this._stopTick();
        if (this._act.end('timer')) this._onChange();
    }

    _step() {
        const left = this._left();
        this._act.update('timer', {remaining: left});
        if (left <= 0) {
            this._tick = 0;
            const total = this._total;
            this._act.end('timer');
            const f = this._feed();
            if (f) f.alert({...timerDoneAlert(total), onAct: () => this.start(total)});
            else Main.notify('Timer done', timerDoneAlert(total).body);
            this._onChange();
            return GLib.SOURCE_REMOVE;
        }
        this._onChange();
        return GLib.SOURCE_CONTINUE;
    }

    _stopTick() {
        if (this._tick) { GLib.Source.remove(this._tick); this._tick = 0; }
    }
}
