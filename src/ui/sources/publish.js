import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {KINDS} from '../../model/activities.js';

const XML = `<node><interface name="org.guavalauncher.Activities">
  <method name="Publish"><arg type="s" direction="in" name="kind"/><arg type="s" direction="in" name="json"/></method>
  <method name="End"><arg type="s" direction="in" name="kind"/></method>
</interface></node>`;

/**
 * Lets any program feed the island: `Publish("nav", '{"distance":"250 m","instruction":"Turn left"}')`.
 * Navigation has no standard source on GNOME, so this is its source; it also works for the others.
 */
export class PublishSource {
    constructor({disposer, activities, onChange}) {
        this._act = activities;
        this._onChange = onChange;
        this._impl = Gio.DBusExportedObject.wrapJSObject(XML, this);
        this._impl.export(Gio.DBus.session, '/org/guavalauncher/Activities');
        this._own = Gio.bus_own_name_on_connection(Gio.DBus.session, 'org.guavalauncher.Activities', Gio.BusNameOwnerFlags.NONE, null, null);
        disposer.add(() => { this._impl.unexport(); Gio.bus_unown_name(this._own); });
    }

    Publish(kind, json) {
        if (!KINDS.includes(kind) || kind === 'power') throw new GLib.Error(Gio.DBusError, Gio.DBusError.INVALID_ARGS, `unknown kind ${kind}`);
        let data;
        try { data = JSON.parse(json); } catch { throw new GLib.Error(Gio.DBusError, Gio.DBusError.INVALID_ARGS, 'bad json'); }
        this._act.start(kind, data);
        this._onChange();
    }

    End(kind) {
        if (this._act.end(kind)) this._onChange();
    }
}
