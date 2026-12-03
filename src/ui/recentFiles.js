import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

/** The search's Files mode: the session's recently used files, newest first, kept until the list file changes. */
const PATH = GLib.build_filenamev([GLib.get_user_data_dir(), 'recently-used.xbel']);
let cache = null, stamp = -1;
const MAX = 200;
const REMOTE = /^\/(run\/user\/\d+\/gvfs|run\/media|media|mnt|net)\//;

export function recentFiles() {
    try {
        const info = Gio.File.new_for_path(PATH).query_info('time::modified', Gio.FileQueryInfoFlags.NONE, null);
        const m = info.get_attribute_uint64('time::modified');
        if (cache && m === stamp) return cache;
        const bf = new GLib.BookmarkFile();
        bf.load_from_file(PATH);
        const out = [];
        // The newest 200 only; files on network or removable mounts are not stat'ed (one stat there can block the Shell for seconds)
        const visited = uri => { try { return bf.get_visited_date_time(uri)?.to_unix() ?? 0; } catch { return 0; } };
        const uris = bf.get_uris().filter(u => u.startsWith('file://')).map(u => [u, visited(u)]).sort((a, b) => b[1] - a[1]).slice(0, MAX);
        for (const [uri, t] of uris) {
            const file = Gio.File.new_for_uri(uri);
            const path = file.get_path();
            if (!path || (!REMOTE.test(path) && !GLib.file_test(path, GLib.FileTest.EXISTS))) continue;
            let mime = 'application/octet-stream';
            try { mime = bf.get_mime_type(uri); } catch {}
            out.push({kind: 'File', name: file.get_basename(), uri, path, t, gicon: Gio.content_type_get_icon(mime),
                launch: () => Gio.AppInfo.launch_default_for_uri(uri, global.create_app_launch_context(0, -1))});
        }
        cache = out;
        stamp = m;
        return out;
    } catch (e) {
        if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_FOUND)) console.debug(`guava-launcher: recent files: ${e.message}`);
        return [];
    }
}
