import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {ICON} from '../../model/icons.js';
import {Slider} from 'resource:///org/gnome/shell/ui/slider.js';
import * as Volume from 'resource:///org/gnome/shell/ui/status/volume.js';

const gset = id => new Gio.Settings({schema_id: id});

/**
 * A D-Bus object's properties through a proxy made in the background (the Shell is the compositor: a blocking call freezes
 * every frame). `get` reads the last value the service sent (undefined until it has); `set` writes one and returns at once.
 */
class Props {
    constructor(bus, name, path, iface, cancellable) {
        this._proxy = null;
        this._iface = iface;
        this._cancellable = cancellable;
        Gio.DBusProxy.new_for_bus(bus, Gio.DBusProxyFlags.DO_NOT_AUTO_START, null, name, path, iface, cancellable, (_o, res) => {
            try { this._proxy = Gio.DBusProxy.new_for_bus_finish(res); } catch (e) {
                if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) console.debug(`guava-launcher: ${iface}: ${e.message}`);
            }
        });
    }

    get(prop) { return this._proxy?.get_cached_property(prop)?.deep_unpack(); }

    set(prop, value, what) {
        const p = this._proxy;
        if (!p) return;
        p.set_cached_property(prop, value); // the card shows the new state at once; the service's own change follows
        p.call('org.freedesktop.DBus.Properties.Set', new GLib.Variant('(ssv)', [this._iface, prop, value]), Gio.DBusCallFlags.NONE, 2000,
            this._cancellable, (_p, res) => {
                try { p.call_finish(res); } catch (e) {
                    if (!e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) console.warn(`guava-launcher: ${what}: ${e.message}`);
                }
            });
    }
}

/** The quick settings card's controls: four toggles, volume and brightness. */
export class QuickSettings {
    constructor() {
        this._notif = gset('org.gnome.desktop.notifications');
        this._color = gset('org.gnome.settings-daemon.plugins.color');
        this._cancel = new Gio.Cancellable();
        const sys = Gio.BusType.SYSTEM, c = this._cancel;
        this._nm = new Props(sys, 'org.freedesktop.NetworkManager', '/org/freedesktop/NetworkManager', 'org.freedesktop.NetworkManager', c);
        this._bt = new Props(sys, 'org.bluez', '/org/bluez/hci0', 'org.bluez.Adapter1', c);
        this._power = new Props(sys, 'org.freedesktop.UPower', '/org/freedesktop/UPower/devices/DisplayDevice', 'org.freedesktop.UPower.Device', c);
        this._screen = new Props(Gio.BusType.SESSION, 'org.gnome.SettingsDaemon.Power', '/org/gnome/SettingsDaemon/Power',
            'org.gnome.SettingsDaemon.Power.Screen', c);
    }

    destroy() { this._cancel.cancel(); }

    toggles() {
        const b = v => new GLib.Variant('b', v);
        return [
            {name: 'Wi-Fi', icon: ICON.wifi, get: () => this._nm.get('WirelessEnabled') ?? false, set: on => this._nm.set('WirelessEnabled', b(on), 'wifi')},
            {name: 'Bluetooth', icon: ICON.bluetooth, get: () => this._bt.get('Powered') ?? false, set: on => this._bt.set('Powered', b(on), 'bluetooth')},
            {name: 'Do not disturb', icon: ICON.dnd, get: () => !this._notif.get_boolean('show-banners'), set: on => this._notif.set_boolean('show-banners', !on)},
            {name: 'Night light', icon: ICON.night, get: () => this._color.get_boolean('night-light-enabled'), set: on => this._color.set_boolean('night-light-enabled', on)},
        ];
    }

    /** Battery percentage of the display device, or null on a machine without one. */
    battery() {
        const p = Math.round(this._power.get('Percentage') ?? 0);
        return p > 0 ? p : null;
    }

    volume() {
        const mixer = Volume.getMixerControl();
        const sink = mixer.get_default_sink();
        const max = mixer.get_vol_max_norm();
        const slider = new Slider(sink ? sink.volume / max : 0);
        slider.x_expand = true;
        slider.accessible_name = 'Volume';
        slider.connect('notify::value', () => {
            if (!sink) return;
            sink.volume = slider.value * max;
            sink.push_volume();
        });
        return {icon: ICON.volume, slider};
    }

    brightness() {
        const slider = new Slider(0.5);
        slider.x_expand = true;
        slider.accessible_name = 'Brightness';
        const value = this._screen.get('Brightness') ?? -1;
        if (value < 0) { slider.reactive = false; slider.opacity = 90; } else slider.value = value / 100;
        slider.connect('notify::value', () => {
            if (value >= 0) this._screen.set('Brightness', new GLib.Variant('i', Math.round(slider.value * 100)), 'brightness');
        });
        return {icon: ICON.brightness, slider};
    }
}
