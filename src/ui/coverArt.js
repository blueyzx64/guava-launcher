import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Soup from 'gi://Soup?version=3.0';

/**
 * Album art for the media orb and card. MPRIS players give `mpris:artUrl` as a file:// URL (most local players) or an
 * http(s) URL (Spotify, browsers). Remote art is downloaded once into ~/.cache/guava-launcher/art and served from there.
 * `artUri(url, cb)` calls cb with a file:// URI, or null when there is no usable art (cb may run synchronously).
 */
const DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'guava-launcher', 'art']);
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 200;
const pending = new Map(); // url -> callbacks waiting for its download
let session = null, cancel = null, swept = false;

const cachePath = url => GLib.build_filenamev([DIR, GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, url, -1)]);

export function artUri(url, cb) {
    if (!url) { cb(null); return; }
    if (url.startsWith('file://')) { cb(url); return; }
    if (!/^https?:\/\//.test(url)) { cb(null); return; }
    const path = cachePath(url);
    if (GLib.file_test(path, GLib.FileTest.EXISTS)) { cb(Gio.File.new_for_path(path).get_uri()); return; }
    if (pending.has(url)) { pending.get(url).push(cb); return; }
    pending.set(url, [cb]);
    if (!swept) { swept = true; sweep(); }
    const done = uri => { const cbs = pending.get(url) ?? []; pending.delete(url); cbs.forEach(f => f(uri)); };
    try {
        session ??= new Soup.Session({timeout: 10, max_conns: 2});
        cancel ??= new Gio.Cancellable();
        const msg = Soup.Message.new('GET', url);
        session.send_and_read_async(msg, GLib.PRIORITY_LOW, cancel, (s, res) => {
            try {
                const bytes = s.send_and_read_finish(res);
                if (msg.get_status() !== Soup.Status.OK || bytes.get_size() === 0 || bytes.get_size() > MAX_BYTES) { done(null); return; }
                GLib.mkdir_with_parents(DIR, 0o700);
                const file = Gio.File.new_for_path(path);
                file.replace_contents(bytes.toArray(), null, false, Gio.FileCreateFlags.PRIVATE, null);
                done(file.get_uri());
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) console.warn(`guava-launcher: cover art ${url}: ${e.message}`);
                done(null);
            }
        });
    } catch (e) {
        console.warn(`guava-launcher: cover art ${url}: ${e.message}`);
        done(null);
    }
}

/** Turn-off: stops downloads in flight and drops the session. */
export function disposeCoverArt() {
    cancel?.cancel();
    cancel = null;
    session?.abort();
    session = null;
    pending.clear();
    swept = false;
}

/** The art cache keeps the newest MAX_FILES pictures; older ones go, once per session, off the main loop. */
function sweep() {
    const dir = Gio.File.new_for_path(DIR);
    dir.enumerate_children_async('standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, null, (d, res) => {
        let en;
        try { en = d.enumerate_children_finish(res); } catch { return; }
        const all = [];
        const next = () => en.next_files_async(100, GLib.PRIORITY_LOW, null, (e, r) => {
            let infos = [];
            try { infos = e.next_files_finish(r); } catch {}
            if (infos.length) { all.push(...infos); next(); return; }
            en.close_async(GLib.PRIORITY_LOW, null, (x, rr) => { try { x.close_finish(rr); } catch {} });
            all.sort((a, b) => b.get_attribute_uint64('time::modified') - a.get_attribute_uint64('time::modified'));
            for (const i of all.slice(MAX_FILES)) d.get_child(i.get_name()).delete_async(GLib.PRIORITY_LOW, null, (f, rr) => { try { f.delete_finish(rr); } catch {} });
        });
        next();
    });
}

/**
 * St style for a box that shows cover art: rounded, a warm gradient underneath while there is no picture. The
 * picture itself goes on as the box's content (ui/picture.js), never as a CSS background-image, which St decodes while it paints.
 */
export function artStyle(_uri, radius) {
    return `border-radius: ${radius}px; background-gradient-direction: vertical; background-gradient-start: #ff9a6b; background-gradient-end: #c2416b;`;
}
