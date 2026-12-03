import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

/**
 * Pictures on tiles and cover art, handed to the GPU as an St.ImageContent, never decoded on the Shell's main thread: a CSS
 * background-image is decoded by St while it paints, and GdkPixbuf's async decode still runs its loader on the main thread. So a
 * helper process (ui/pictureWorker.js) decodes and leaves raw RGBA, cropped, sized and rounded, in ~/.cache/guava-launcher/pictures;
 * the Shell reads that file asynchronously and uploads it.
 *
 * `setPicture(actor, uri, {w, h, radius})` shows the picture at w x h logical px, cover-cropped, its corners rounded in the pixels
 * (no effect, no offscreen), once it is there; until then the actor keeps its own style (a soft tile, a gradient). Files are keyed by
 * path, change time, size and radius; ones older than a week are swept once a session. The last few dozen are also kept in memory so
 * a card built again shows them at once.
 */
const DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'guava-launcher', 'pictures']);
const OLD_DIR = GLib.build_filenamev([GLib.get_user_cache_dir(), 'guava-launcher', 'thumbs']); // the PNG copies before the worker
const WORKER = GLib.build_filenamev([GLib.path_get_dirname(GLib.filename_from_uri(import.meta.url)[0]), 'pictureWorker.js']);
const WEEK_S = 7 * 24 * 3600;
const MAX = 64; // in memory
const IDLE_MS = 300000; // the helper is closed after five minutes without pictures
const cache = new Map(); // key -> St.ImageContent, newest last
const pending = new Map(); // key -> callbacks
let swept = false;
let gjs;

const scale = () => St.ThemeContext.get_for_stage(global.stage).scale_factor;

function remember(key, content) {
    cache.delete(key);
    cache.set(key, content);
    while (cache.size > MAX) cache.delete(cache.keys().next().value);
}

/**
 * The helper: one process, fed a job per line and answering in order. Starting a process costs the Shell's main thread 12-23 ms
 * (forking it), so one is kept while pictures come and closed after IDLE_MS without any (~20 MB while it lives).
 */
const worker = {proc: null, stdin: null, stdout: null, waiting: [], lines: [], writing: false, idle: 0};

function stopWorker() {
    if (worker.idle) GLib.Source.remove(worker.idle);
    worker.idle = 0;
    const {stdin, waiting} = worker;
    worker.proc = worker.stdin = worker.stdout = null;
    worker.waiting = [];
    worker.lines = [];
    worker.writing = false;
    try { stdin?.close(null); } catch {} // the helper ends at the end of its input
    for (const cb of waiting) cb(false);
}

function readReplies(w) {
    w.stdout.read_line_async(GLib.PRIORITY_LOW, null, (s, res) => {
        let line = null;
        try { [line] = s.read_line_finish_utf8(res); } catch {}
        if (worker.stdout !== s) return;
        if (line === null) { stopWorker(); return; } // it died: what it had is lost, the next picture starts another
        worker.waiting.shift()?.(line === 'ok');
        if (!worker.waiting.length) {
            worker.idle = GLib.timeout_add(GLib.PRIORITY_LOW, IDLE_MS, () => { worker.idle = 0; stopWorker(); return GLib.SOURCE_REMOVE; });
        }
        readReplies(w);
    });
}

/** Has the helper decode a job; cb(ok). */
function work(job, cb) {
    if (worker.idle) { GLib.Source.remove(worker.idle); worker.idle = 0; }
    if (!worker.proc) {
        gjs ??= GLib.find_program_in_path('gjs');
        if (!gjs) { console.warn('guava-launcher: picture: no gjs to decode with'); cb(false); return; }
        try {
            worker.proc = Gio.Subprocess.new([gjs, '-m', WORKER],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        } catch (e) { console.warn(`guava-launcher: picture: ${e.message}`); cb(false); return; }
        worker.stdin = worker.proc.get_stdin_pipe();
        worker.stdout = new Gio.DataInputStream({base_stream: worker.proc.get_stdout_pipe()});
        readReplies(worker);
    }
    worker.waiting.push(cb);
    worker.lines.push(`${JSON.stringify(job)}\n`);
    writeJobs();
}

/** Writes the queued jobs one at a time (a stream takes one write at once). */
function writeJobs() {
    if (worker.writing || !worker.lines.length) return;
    worker.writing = true;
    const out = worker.stdin;
    out.write_all_async(new TextEncoder().encode(worker.lines.shift()), GLib.PRIORITY_LOW, null, (s, res) => {
        try { s.write_all_finish(res); } catch { if (worker.stdin === out) stopWorker(); return; }
        if (worker.stdin !== out) return;
        worker.writing = false;
        writeJobs();
    });
}

/** The extension is going away: the helper ends, the pictures in memory are let go. */
export function closePictures() {
    stopWorker();
    cache.clear();
    pending.clear();
}

/** The raw file read off the main loop; cb(St.ImageContent | null). */
function load(out, cb) {
    out.load_contents_async(null, (f, res) => {
        let data;
        try { [, data] = f.load_contents_finish(res); } catch { cb(null); return; }
        try {
            const dv = new DataView(data.buffer, data.byteOffset, data.byteLength);
            if (data.byteLength < 12 || dv.getUint32(0, false) !== 0x47504943) { cb(null); return; }
            const w = dv.getUint32(4, true), h = dv.getUint32(8, true);
            if (!w || !h || data.byteLength !== 12 + w * h * 4) { cb(null); return; }
            const content = St.ImageContent.new_with_preferred_size(w, h);
            content.set_bytes(global.stage.context.get_backend().get_cogl_context(), new GLib.Bytes(data.subarray(12)),
                Cogl.PixelFormat.RGBA_8888, w, h, w * 4);
            cb(content);
        } catch (e) { console.warn(`guava-launcher: picture: ${e.message}`); cb(null); }
    });
}

/** The picture for `uri` at w x h logical px with corner radius `radius`, or null (cb gets it later). */
export function picture(uri, {w, h, radius = 0}, cb) {
    if (!uri) { cb?.(null); return null; }
    const k = scale() * 2; // twice the screen's scale: sharp when the tile grows a little (the fly-in art, hover)
    const pw = Math.ceil(w * k), ph = Math.ceil(h * k), rpx = Math.round(radius * k);
    const key = `${uri}\n${pw}x${ph}\n${rpx}`;
    const hit = cache.get(key);
    if (hit) { remember(key, hit); cb?.(hit); return hit; }
    if (pending.has(key)) { if (cb) pending.get(key).push(cb); return null; }
    pending.set(key, cb ? [cb] : []);
    const done = content => {
        if (content) remember(key, content);
        const cbs = pending.get(key) ?? [];
        pending.delete(key);
        for (const c of cbs) c(content);
    };
    let file;
    try { file = Gio.File.new_for_uri(uri); } catch { done(null); return null; }
    const path = file.get_path();
    if (!path) { done(null); return null; }
    if (!swept) { swept = true; sweep(DIR); sweep(OLD_DIR); }
    file.query_info_async('time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, null, (f, res) => {
        let mtime;
        try { mtime = f.query_info_finish(res).get_attribute_uint64('time::modified'); } catch { done(null); return; }
        const name = GLib.compute_checksum_for_string(GLib.ChecksumType.SHA1, `${path}\n${mtime}\n${pw}x${ph}\n${rpx}`, -1);
        const out = Gio.File.new_for_path(GLib.build_filenamev([DIR, `${name}.rgba`]));
        load(out, made => {
            if (made) { done(made); return; }
            GLib.mkdir_with_parents(DIR, 0o700);
            work({in: path, out: out.get_path(), pw, ph, r: rpx}, ok => { if (ok) load(out, done); else done(null); });
        });
    });
    return null;
}

/**
 * Shows `uri` on `actor` (w x h logical px, rounded by `radius`) once it is there; `null` takes the picture away. The picture is on a
 * child filling the actor: St paints an actor's CSS background over its own content, so the actor's style (a soft tile, a gradient)
 * stays underneath as the placeholder. A later call wins over one still loading.
 */
export function setPicture(actor, uri, {w, h, radius = 0}) {
    let pic = actor._guavaPicActor;
    if (!pic) {
        pic = actor._guavaPicActor = new Clutter.Actor({content_gravity: Clutter.ContentGravity.RESIZE_FILL, x_expand: true, y_expand: true});
        pic.add_constraint(new Clutter.BindConstraint({source: actor, coordinate: Clutter.BindCoordinate.SIZE}));
        if (actor instanceof St.Bin && !actor.child) actor.set_child(pic); else actor.add_child(pic);
        pic.connect('destroy', () => { actor._guavaPicActor = null; });
    }
    actor._guavaPic = uri ?? null;
    if (!uri) { pic.set_content(null); return; }
    const show = content => {
        if (!content || actor._guavaPicActor !== pic || actor._guavaPic !== uri) return;
        pic.set_content(content);
    };
    if (!picture(uri, {w, h, radius}, show)) pic.set_content(null);
}

/** What `setPicture` shows on `actor` now, or null. */
export const pictureOf = actor => actor?._guavaPicActor?.get_content() ?? null;

function sweep(path) {
    const dir = Gio.File.new_for_path(path);
    const old = GLib.get_real_time() / 1e6 - WEEK_S;
    dir.enumerate_children_async('standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, null, (d, res) => {
        let en;
        try { en = d.enumerate_children_finish(res); } catch { return; }
        const next = () => en.next_files_async(100, GLib.PRIORITY_LOW, null, (e, r) => {
            let infos = [];
            try { infos = e.next_files_finish(r); } catch {}
            if (!infos.length) { en.close_async(GLib.PRIORITY_LOW, null, (x, rr) => { try { x.close_finish(rr); } catch {} }); return; }
            for (const i of infos) {
                if (path === OLD_DIR || i.get_attribute_uint64('time::modified') < old)
                    d.get_child(i.get_name()).delete_async(GLib.PRIORITY_LOW, null, (f, rr) => { try { f.delete_finish(rr); } catch {} });
            }
            next();
        });
        next();
    });
}
