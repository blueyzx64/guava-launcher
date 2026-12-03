import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as MessageTray from 'resource:///org/gnome/shell/ui/messageTray.js';

import {classifyNotice} from '../../model/pillPeeks.js';
import {appForType} from '../opening.js';

/** The notification source's icon name. Shell 50's Source.iconName reads a property the class does not have, so the themed icon is read first. */
function sourceIconName(source) {
    if (source?.icon instanceof Gio.ThemedIcon) return source.icon.get_names()[0] ?? '';
    return source?.iconName ?? '';
}

/**
 * The pill takes over desktop notification banners. GNOME queues a banner on its tray; when the queue
 * changes we move the new notifications onto the pill (they stay in the notification list) so the stock
 * banner never shows. The pill shows GNOME's own screenshot notification as an image peek and critical
 * ones as alerts. The tray's queue is private API: it is read in takeQueue() only, behind a feature check.
 */
/** The folder GNOME saves screenshots under, as the caption shows it ("Pictures"). */
const picturesName = () => {
    const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_PICTURES);
    return dir ? GLib.path_get_basename(dir) : 'Pictures';
};

/** The app behind a notification source: GNOME's app (Shell.App) when it has one, else its title and icon. */
function sourceApp(source) {
    const app = source?.app;
    if (app?.get_name) return {name: app.get_name(), gicon: app.get_icon?.() ?? null};
    return source?.title ? {name: source.title, gicon: source.icon ?? null} : null;
}

export class NotificationSource {
    /** @param {{disposer, feed: ()=>object|null}} o feed() is the pill's feed (null while the pill is rebuilt: GNOME keeps the banner then) */
    constructor({disposer, feed, skip = () => false, opening = () => {}}) {
        this._feed = feed;
        this._opening = opening;
        this._skip = skip;
        const tray = Main.messageTray;
        this._tray = tray;
        this._warned = false;
        // 'queue-changed' fires before the tray's own _updateState: draining the queue here leaves it nothing to show
        disposer.connect(tray, 'queue-changed', () => this._drain());
        this._drain();
        // Do Not Disturb (show-banners off): GNOME queues no banner, so nothing above reaches the pill. A screenshot still peeks (the
        // user just took it) and other notices go to the +N badge, so they are taken from the sources directly
        this._banners = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        const watch = src => src.connectObject('notification-request-banner', (_s, n) => this._quiet(n), this);
        for (const src of tray.getSources?.() ?? []) watch(src);
        disposer.connect(tray, 'source-added', (_t, src) => watch(src));
        disposer.add(() => { for (const src of tray.getSources?.() ?? []) src.disconnectObject(this); });
    }

    /** A notification GNOME shows no banner for because Do Not Disturb is on (critical ones still queue, and come through _drain). */
    _quiet(n) {
        if (this._banners.get_boolean('show-banners') || n.acknowledged || n.urgency === MessageTray.Urgency.LOW ||
            n.urgency === MessageTray.Urgency.CRITICAL) return;
        const feed = this._feed();
        if (feed && !this._skip(n)) this._toPill(feed, n);
    }

    /** The notifications GNOME queued for a banner, taken off its queue; none (and GNOME keeps its banners) if the private field is gone. */
    _takeQueue() {
        const queue = this._tray._notificationQueue;
        if (!Array.isArray(queue)) {
            if (!this._warned) console.warn('guava-launcher: MessageTray has no _notificationQueue; stock banners stay');
            this._warned = true;
            return [];
        }
        return queue.splice(0, queue.length);
    }

    _drain() {
        const feed = this._feed();
        if (!feed) return; // no pill yet: GNOME's own banner stays
        for (const n of this._takeQueue()) if (!this._skip(n)) this._toPill(feed, n);
    }

    /**
     * Opening a notification opens its app; a screenshot opens in the image viewer. The pill says which. `app` is
     * looked up at click time: the default can change while the notice waits.
     */
    _open(n, app = () => sourceApp(n.source)) {
        return () => {
            try { n.activate(); } catch (e) { console.warn(`guava-launcher: open notification: ${e.message}`); return; }
            this._opening(app());
        };
    }

    _toPill(feed, n) {
        const kind = classifyNotice({
            iconName: sourceIconName(n.source),
            hasImage: n.gicon instanceof St.ImageContent,
            critical: n.urgency === (MessageTray.Urgency?.CRITICAL ?? 3),
        });
        const title = n.title ?? n.source?.title ?? '', body = n.body ?? '';
        if (kind === 'shot') feed.shot({content: n.gicon, title, where: picturesName(), onOpen: this._open(n, () => appForType('image/png'))});
        else if (kind === 'alert') feed.alert({title, body, gicon: n.gicon ?? n.source?.icon ?? null, act: 'Open', onAct: this._open(n)});
        else feed.notice({app: n.source?.title ?? '', title, body, gicon: n.gicon ?? n.source?.icon ?? null, onOpen: this._open(n), onDismiss: () => { try { n.acknowledged = true; } catch { /* already gone */ } }});
    }
}
