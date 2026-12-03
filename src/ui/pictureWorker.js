import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

/**
 * Decodes pictures for ui/picture.js in its own process (`gjs -m pictureWorker.js`): one job per line on stdin, a JSON
 * {in, out, pw, ph, r}, answered in order with "ok" or "no" on stdout; it ends when stdin closes. GdkPixbuf may decode through
 * glycin, whose "async" stream decode still runs the loader on the calling thread: in the Shell a large screenshot blocks the main
 * loop for tens of ms. Here it may block. Each picture is cover-cropped to pw x ph px,
 * its corners rounded by r px in the alpha, and written to `out` as raw RGBA: "GPIC", width and height (uint32 LE), then the rows
 * with no padding. The Shell only reads the file and hands the bytes to the GPU.
 */

function roundCorners(px, w, h, stride, rad) {
    if (rad <= 0) return;
    const n = Math.min(Math.ceil(rad), Math.floor(w / 2), Math.floor(h / 2));
    for (let y = 0; y < n; y++) {
        for (let x = 0; x < n; x++) {
            const dx = rad - x - 0.5, dy = rad - y - 0.5;
            const a = Math.min(1, Math.max(0, rad - Math.sqrt(dx * dx + dy * dy) + 0.5));
            if (a >= 1) continue;
            for (const [cx, cy] of [[x, y], [w - 1 - x, y], [x, h - 1 - y], [w - 1 - x, h - 1 - y]]) {
                const o = cy * stride + cx * 4 + 3;
                px[o] = Math.round(px[o] * a);
            }
        }
    }
}

/** Decodes `inPath` cover-cropped to pw x ph px, rounded by r px, into `outPath`; throws when it cannot. */
function job(inPath, outPath, pw, ph, r) {
    const [, iw, ih] = GdkPixbuf.Pixbuf.get_file_info(inPath);
    if (!iw || !ih) throw new Error('not a picture');
    // Cover: the side that is short for the box's shape is scaled to it, the other one is cropped
    const [sw, sh] = iw / ih > pw / ph ? [-1, Math.min(ih, ph)] : [Math.min(iw, pw), -1];
    const pb = GdkPixbuf.Pixbuf.new_from_file_at_scale(inPath, sw, sh, true);
    const cw = Math.min(pb.width, Math.round(pb.height * pw / ph)), ch = Math.min(pb.height, Math.round(pb.width * ph / pw));
    const sub = pb.new_subpixbuf(Math.floor((pb.width - cw) / 2), Math.floor((pb.height - ch) / 2), cw, ch).add_alpha(false, 0, 0, 0);
    const src = sub.read_pixel_bytes().toArray();
    roundCorners(src, cw, ch, sub.rowstride, r * cw / pw);
    const out = new Uint8Array(12 + cw * ch * 4);
    out.set([0x47, 0x50, 0x49, 0x43]);
    const dv = new DataView(out.buffer);
    dv.setUint32(4, cw, true);
    dv.setUint32(8, ch, true);
    for (let y = 0; y < ch; y++) out.set(src.subarray(y * sub.rowstride, y * sub.rowstride + cw * 4), 12 + y * cw * 4);
    GLib.file_set_contents(outPath, out); // atomic: a temporary file renamed over outPath
}

const input = new Gio.DataInputStream({base_stream: new GioUnix.InputStream({fd: 0, close_fd: false})});
const output = new GioUnix.OutputStream({fd: 1, close_fd: false});
const enc = new TextEncoder(), dec = new TextDecoder();
for (;;) {
    const [line] = input.read_line(null);
    if (line === null) break;
    let ok = false;
    try {
        const j = JSON.parse(dec.decode(line));
        job(j.in, j.out, j.pw, j.ph, j.r);
        ok = true;
    } catch { /* unreadable: the Shell keeps the placeholder */ }
    output.write_all(enc.encode(ok ? 'ok\n' : 'no\n'), null);
    output.flush(null);
}
