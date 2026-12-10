import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {formatClock} from '../../model/activities.js';
import {CARD_MS, countdownAlert, Countdown, FINAL_S, policyFrom, secondsToAction, START_S} from '../../model/batteryDeadline.js';

const WATCH_S = 600; // tick once a second only this close to the end
const now = () => GLib.get_monotonic_time() / 1e6;

/** The last minute on battery: a card with a sound, then a live activity beside the island until power returns or the machine acts. */
export class BatteryCountdown {
    constructor({disposer, activities, onChange, feed, settings, powerSaver}) {
        this._act = activities;
        this._onChange = onChange;
        this._feed = feed;
        this._settings = settings;
        this._powerSaver = powerSaver;
        this._count = new Countdown();
        this._policy = policyFrom('');
        this._action = 'Suspend';
        this._tick = 0;
        this._left = null;
        this._cancel = new Gio.Cancellable();
        disposer.add(() => { this._cancel.cancel(); this._stopTick(); });
        disposer.connect(settings, 'changed::battery-countdown', () => this._sync());
        Gio.File.new_for_path('/etc/UPower/UPower.conf').load_contents_async(this._cancel, (file, res) => {
            try {
                this._policy = policyFrom(new TextDecoder().decode(file.load_contents_finish(res)[1]));
            } catch { /* no config file: UPower's defaults */ }
        });
        Gio.DBus.system.call('org.freedesktop.UPower', '/org/freedesktop/UPower', 'org.freedesktop.UPower', 'GetCriticalAction', null, null,
            Gio.DBusCallFlags.NO_AUTO_START, 2000, this._cancel, (conn, res) => {
                try {
                    this._action = conn.call_finish(res).deepUnpack()[0];
                } catch { /* no UPower: there will be no readings either */ }
            });
    }

    /** @param {{onBattery, energy, energyFull, rate, timeToEmpty, warning}} reading */
    reading(reading) {
        this._reading = reading;
        this._readAt = now();
        this._sync();
    }

    /** The activity was clicked: the card again. */
    reopen() {
        if (this._left !== null) this._card(CARD_MS);
    }

    _card(holdMs) {
        const feed = this._feed();
        feed?.alert({...countdownAlert(formatClock(this._left), this._action, holdMs), onAct: () => this._powerSaver(feed)});
    }

    _sync() {
        let estimate = this._settings.get_boolean('battery-countdown') ? secondsToAction(this._reading, this._policy) : null;
        if (estimate !== null) estimate -= now() - this._readAt;
        const was = this._left;
        this._left = this._count.update(estimate, now());
        if (estimate !== null && estimate < WATCH_S) this._startTick();
        else this._stopTick();

        const feed = this._feed();
        if (this._left === null) {
            if (was === null) return;
            this._act.end('power');
            feed?.drop('power');
            feed?.urgent(false);
        } else if (was === null) {
            this._final = this._left <= FINAL_S;
            this._act.start('power', {remaining: this._left, total: Math.min(START_S, this._left)});
            feed?.urgent(true);
            this._card(CARD_MS);
            global.display.get_sound_player().play_from_theme('dialog-warning', 'Battery almost empty', null);
        } else {
            this._act.update('power', {remaining: this._left});
            feed?.urgent(true);
            feed?.amend('power', {title: formatClock(this._left)});
            if (!this._final && this._left <= FINAL_S) {
                this._final = true;
                this._card((this._left + 5) * 1000);
            }
        }
        this._onChange();
    }

    _startTick() {
        if (this._tick) return;
        this._tick = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            this._sync();
            return this._tick ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        });
    }

    _stopTick() {
        if (this._tick) { GLib.Source.remove(this._tick); this._tick = 0; }
    }
}
