import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {downloadDoneStatus} from '../../model/pillPeeks.js';

Gio._promisify(Gio.File.prototype, 'enumerate_children_async', 'enumerate_children_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async', 'next_files_finish');
Gio._promisify(Gio.File.prototype, 'query_info_async', 'query_info_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'close_async', 'close_finish');

const PARTIAL = /\.(part|crdownload|download|partial)$/i;

/**
 * Downloads activity: the partial files browsers leave in the Downloads folder; the total size is unknown, so progress is
 * indeterminate. The latest notification is kept for the card.
 */
export class DownloadsSource {
    constructor({disposer, activities, onChange, feed}) {
        this._feed = feed ?? (() => null);
        this._d = disposer;
        this._act = activities;
        this._onChange = onChange;
        this._notice = null;
        this._dir = Gio.File.new_for_path(GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DOWNLOAD) ?? GLib.get_home_dir());
        try {
            this._monitor = this._dir.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            // A download writes its partial file many times a second: the folder is read at most twice a second, off the main loop
            this._d.connect(this._monitor, 'changed', () => this._queueScan());
            this._d.add(() => { if (this._scanId) GLib.Source.remove(this._scanId); this._scanId = 0; this._cancel?.cancel(); });
            this._d.add(() => this._monitor.cancel());
        } catch (e) { console.warn(`guava-launcher: downloads monitor: ${e.message}`); }
        this._tray = Main.messageTray;
        this._d.connect(this._tray, 'source-added', (_t, src) => this._watchSource(src));
        this._tray.getSources().forEach(s => this._watchSource(s));
        this._scan();
    }

    _watchSource(src) {
        this._d.connect(src, 'notification-added', (_s, n) => {
            this._notice = {title: n.title ?? '', body: n.body ?? ''};
            this._sync();
        });
    }

    dismissNotice() { this._notice = null; this._sync(); }
    get notice() { return this._notice; }

    _queueScan() {
        if (this._scanId) return;
        this._scanId = GLib.timeout_add(GLib.PRIORITY_LOW, 500, () => { this._scanId = 0; this._scan(); return GLib.SOURCE_REMOVE; });
    }

    async _scan() {
        if (this._scanning) { this._queueScan(); return; }
        this._scanning = true;
        this._cancel = new Gio.Cancellable();
        const cancel = this._cancel;
        const out = [];
        try {
            const en = await this._dir.enumerate_children_async('standard::name,standard::size', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancel);
            for (;;) {
                const infos = await en.next_files_async(100, GLib.PRIORITY_LOW, cancel);
                if (!infos.length) break;
                for (const i of infos) if (PARTIAL.test(i.get_name())) out.push({name: i.get_name().replace(PARTIAL, ''), size: i.get_size()});
            }
            en.close_async(GLib.PRIORITY_LOW, null).catch(() => {});
            // A partial file gone while its final file is there, written just now: that download finished (an older file of the same
            // name, left from a cancelled download, does not count)
            const since = GLib.get_real_time() / 1e6 - 30;
            for (const old of this._list ?? []) {
                if (out.some(d => d.name === old.name)) continue;
                const info = await this._dir.get_child(old.name).query_info_async('standard::size,time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, cancel).catch(() => null);
                if (info && info.get_attribute_uint64('time::modified') >= since) this._feed()?.status(downloadDoneStatus(old.name, info.get_size()));
            }
        } catch (e) {
            this._scanning = false;
            if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) return;
            // folder missing or unreadable: no downloads
        }
        this._scanning = false;
        if (cancel.is_cancelled()) return;   // turned off while a look-up was out
        this._list = out;
        this._sync();
    }

    _sync() {
        // Only real downloads make a live activity; the latest notification just fills the card's message row
        const data = {downloads: this._list ?? [], count: (this._list ?? []).length};
        const active = data.count > 0;
        if (active) { if (this._act.has('downloads')) this._act.update('downloads', data); else this._act.start('downloads', data); }
        else this._act.end('downloads');
        this._onChange();
    }

    clear() {
        this._notice = null;
        this._list = [];
        this._act.end('downloads');
        this._onChange();
    }
}
