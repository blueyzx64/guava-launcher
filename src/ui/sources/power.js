import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {chargerStatus, lowBatteryAlert} from '../../model/pillPeeks.js';

const LOW = 3; // UPower WarningLevel: 3 low, 4 critical, 5 action

/**
 * Plugging in or unplugging (UPower's OnBattery) is a status on the pill with the charge, and UPower's low-battery warning is an alert
 * with a Power saver button.
 */
export class PowerSource {
    constructor({disposer, feed, countdown = null}) {
        this._feed = feed;
        this._countdown = countdown;
        this._warn = null;
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, 'org.freedesktop.UPower',
            '/org/freedesktop/UPower/devices/DisplayDevice', 'org.freedesktop.UPower.Device', null, (_o, res) => {
                try {
                    this._proxy = Gio.DBusProxy.new_for_bus_finish(res);
                } catch { return; } // no UPower: nothing to show
                this._warn = this._prop('WarningLevel');
                const id = this._proxy.connect('g-properties-changed', () => this._changed());
                disposer.add(() => this._proxy.disconnect(id));
                this._read();
            });
        // UPower's OnBattery flips the moment the charger goes in or out; the display device's State often goes
        // discharging -> unknown -> charging (or straight to pending-charge / full), so a plug-in is missed
        Gio.DBusProxy.new_for_bus(Gio.BusType.SYSTEM, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, 'org.freedesktop.UPower',
            '/org/freedesktop/UPower', 'org.freedesktop.UPower', null, (_o, res) => {
                try {
                    this._daemon = Gio.DBusProxy.new_for_bus_finish(res);
                } catch { return; }
                this._onBattery = this._daemon.get_cached_property('OnBattery')?.unpack();
                const id = this._daemon.connect('g-properties-changed', () => this._plug());
                disposer.add(() => this._daemon.disconnect(id));
                this._read();
            });
    }

    _read() {
        if (!this._proxy || !this._daemon) return;
        this._countdown?.reading({onBattery: this._onBattery, energy: this._prop('Energy'), energyFull: this._prop('EnergyFull'),
            rate: this._prop('EnergyRate'), timeToEmpty: this._prop('TimeToEmpty'), warning: this._prop('WarningLevel')});
    }

    _plug() {
        const on = this._daemon.get_cached_property('OnBattery')?.unpack();
        if (on === undefined || on === this._onBattery) return;
        const was = this._onBattery;
        this._onBattery = on;
        this._read();
        if (was === undefined) return;
        const pct = Math.round(this._proxy ? this._prop('Percentage') ?? 0 : 0);
        this._feed()?.status(chargerStatus(on ? 2 : (pct >= 100 ? 4 : 1), pct));
    }

    _prop(name) { return this._proxy.get_cached_property(name)?.unpack(); }

    _changed() {
        this._read();
        const s = this._prop('State');
        const warn = this._prop('WarningLevel');
        const pct = Math.round(this._prop('Percentage') ?? 0);
        if (warn !== this._warn) {
            const was = this._warn;
            this._warn = warn;
            if (warn >= LOW && !(was >= LOW) && s === 2) this._low(pct);
        }
    }

    _low(pct) {
        const feed = this._feed();
        if (!feed) return;
        const a = lowBatteryAlert({pct, secs: this._prop('TimeToEmpty') ?? 0});
        feed.alert({...a, onAct: () => this.powerSaver(feed)});
    }

    powerSaver(feed) {
        Gio.DBus.system.call('net.hadess.PowerProfiles', '/net/hadess/PowerProfiles', 'org.freedesktop.DBus.Properties', 'Set',
            new GLib.Variant('(ssv)', ['net.hadess.PowerProfiles', 'ActiveProfile', new GLib.Variant('s', 'power-saver')]), null, Gio.DBusCallFlags.NONE, 2000, null,
            (conn, res) => {
                try {
                    conn.call_finish(res);
                    feed.status({icon: 'leaf', tint: '#30d158', cat: 'Power', text: 'Power saver on'});
                } catch (e) { console.warn(`guava-launcher: power saver: ${e.message}`); }
            });
    }
}
