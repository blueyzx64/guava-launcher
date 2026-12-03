import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {hexColor} from '../model/color.js';
import {PICK, clampView, pickSize, pixelAt, zoomAt} from '../model/imagePick.js';
import {RoundEffect} from './shader.js';
import {cardHead, hbox, text, vbox} from './widgets.js';

/** The crosshair over an actor (GNOME 50+: the actor's own cursor; older: the display's, while the pointer is on it). */
export function crosshair(actor) {
    if ('cursor_type' in actor && Clutter.CursorType) { actor.cursor_type = Clutter.CursorType.CROSSHAIR; return; }
    // at once: the pointer is usually already over the actor, and no enter-event comes until it moves
    global.display.set_cursor?.(Meta.Cursor.CROSSHAIR);
    actor.connect('enter-event', () => { global.display.set_cursor?.(Meta.Cursor.CROSSHAIR); return Clutter.EVENT_PROPAGATE; });
    actor.connect('leave-event', () => { global.display.set_cursor?.(Meta.Cursor.DEFAULT); return Clutter.EVENT_PROPAGATE; });
    actor.connect('destroy', () => global.display.set_cursor?.(Meta.Cursor.DEFAULT));
}

/**
 * The crosshair the moment a tool starts, while its screen capture is still being taken: a transparent full-screen grab (it paints
 * nothing, so the capture never sees it) that holds the cursor and swallows clicks; Escape or a right click cancels. Returns its undo.
 */
export function cursorShield(cancel) {
    const s = new St.Widget({reactive: true, can_focus: true, x: 0, y: 0, width: global.stage.width, height: global.stage.height});
    Main.layoutManager.addTopChrome(s);
    const grab = Main.pushModal(s, {actionMode: Shell.ActionMode.POPUP});
    s.connect('key-press-event', (_a, ev) => { if (ev.get_key_symbol() === Clutter.KEY_Escape) cancel(); return Clutter.EVENT_STOP; });
    s.connect('button-press-event', (_a, ev) => { if (ev.get_button() !== Clutter.BUTTON_PRIMARY) cancel(); return Clutter.EVENT_STOP; });
    s.grab_key_focus();
    global.display.set_cursor?.(Meta.Cursor.CROSSHAIR);
    let done = false;
    return () => {
        if (done) return;
        done = true;
        if (grab) Main.popModal(grab);
        Main.layoutManager.removeChrome(s);
        s.destroy();
    };
}

/** Loads a picture off the main loop. @returns {Promise<{pixbuf, data:Uint8Array, stride:number, channels:number, iw:number, ih:number, size}>} */
export async function loadPick(path) {
    const stream = await new Promise((resolve, reject) => Gio.File.new_for_path(path).read_async(GLib.PRIORITY_DEFAULT, null, (f, res) => {
        try { resolve(f.read_finish(res)); } catch (e) { reject(e); }
    }));
    let pixbuf = await new Promise((resolve, reject) => GdkPixbuf.Pixbuf.new_from_stream_async(stream, null, (_s, res) => {
        try { resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(res)); } catch (e) { reject(e); }
    }));
    stream.close(null);
    if (!pixbuf.get_has_alpha()) pixbuf = pixbuf.add_alpha(false, 0, 0, 0);
    const iw = pixbuf.get_width(), ih = pixbuf.get_height();
    return {pixbuf, data: pixbuf.get_pixels(), stride: pixbuf.get_rowstride(), channels: pixbuf.get_n_channels(), iw, ih, size: pickSize(iw, ih)};
}

/**
 * The card: the picture fitted in, the colour under the pointer in the header and in a loupe beside it. The wheel zooms about the
 * pointer, a drag moves the zoomed picture, a click copies the colour and closes the card.
 * @param {{island:object, sz:object, pick:object, onPick:(hex:string)=>void}} o
 */
export function buildImagePick({island, sz, pick, onPick}) {
    const {imgW: W, imgH: H} = pick.size;
    const page = vbox(`padding: ${PICK.padY}px ${PICK.padX}px;`);
    page.hooks = {};
    page.set_size(sz.w, sz.h);
    const swatch = new St.Widget({width: 16, height: 16, y_align: Clutter.ActorAlign.CENTER, style: 'border-radius: 8px; border: 1px solid rgba(255,255,255,0.35);'});
    const hexL = text('', {size: 13, weight: 600});
    hexL.y_align = Clutter.ActorAlign.CENTER;
    const right = hbox('spacing: 8px;');
    right.add_child(swatch);
    right.add_child(hexL);
    page.add_child(cardHead(island, 'Pick a colour', {right, back: {label: 'Close', onClick: () => island.collapse()}}));

    // The picture's box, its corners rounded; the picture inside is moved and scaled for the zoom
    const box = new St.Widget({layout_manager: new Clutter.FixedLayout(), reactive: true, clip_to_allocation: true, width: W, height: H,
        x_align: Clutter.ActorAlign.CENTER, accessible_name: 'Picture'});
    const content = St.ImageContent.new_with_preferred_size(pick.iw, pick.ih);
    content.set_bytes(global.stage.context.get_backend().get_cogl_context(), pick.pixbuf.read_pixel_bytes(), Cogl.PixelFormat.RGBA_8888,
        pick.iw, pick.ih, pick.stride);
    const img = new Clutter.Actor({content, width: W, height: H, reactive: false});
    // Pixels stay pixels when zoomed in (the loupe's point)
    img.set_content_scaling_filters(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.NEAREST);
    box.add_child(img);
    const round = new RoundEffect();
    round.setFloat('u_size', W, H);
    round.setFloat('u_r', 12);
    box.add_effect(round);

    // The loupe: a round magnifier of N x N of the picture's own pixels, the middle one ringed. It fits the picture with an 8 px
    // margin however short the picture is; the hex is in the header
    const N = PICK.loupe, mid = Math.floor(N / 2), M = 8;
    const C = Math.max(4, Math.min(PICK.cell, Math.floor((Math.min(W, H) - 2 * M) / N)));
    const D = N * C;
    const loupe = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: D, height: D, reactive: false, visible: false});
    const grid = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: D, height: D});
    const gridRound = new RoundEffect();
    gridRound.setFloat('u_size', D, D);
    gridRound.setFloat('u_r', D / 2);
    grid.add_effect(gridRound);
    const cells = [];
    for (let j = 0; j < N; j++) {
        for (let i = 0; i < N; i++) {
            const c = new St.Widget({x: i * C, y: j * C, width: C, height: C});
            grid.add_child(c);
            cells.push(c);
        }
    }
    grid.add_child(new St.Widget({x: mid * C - 1, y: mid * C - 1, width: C + 2, height: C + 2, style: 'border: 2px solid white; border-radius: 2px;'}));
    loupe.add_child(grid);
    // The rim: white over a dark hairline, so it reads on light and dark pictures alike
    loupe.add_child(new St.Widget({width: D, height: D, style: `border-radius: ${D / 2}px; border: 1px solid rgba(0,0,0,0.35);`}));
    loupe.add_child(new St.Widget({x: 1, y: 1, width: D - 2, height: D - 2, style: `border-radius: ${D / 2 - 1}px; border: 2px solid rgba(255,255,255,0.92);`}));
    box.add_child(loupe);
    page.add_child(box);

    let v = {zoom: 1, ox: 0, oy: 0};
    let p = null; // the pointer in the box
    let press = null; // {x, y, ox, oy, drag}
    const rgb = (x, y) => {
        const o = y * pick.stride + x * pick.channels;
        return [pick.data[o], pick.data[o + 1], pick.data[o + 2]];
    };
    const hexAt = q => hexColor(rgb(...pixelAt(v, q[0], q[1], W, H, pick.iw, pick.ih)));
    const place = () => {
        img.set_position(Math.round(v.ox), Math.round(v.oy));
        img.set_size(Math.round(W * v.zoom), Math.round(H * v.zoom));
    };
    let gone = false;
    page.connect('destroy', () => { gone = true; });
    const render = () => {
        if (gone) return;
        if (!p) { loupe.visible = false; return; }
        const [cx, cy] = pixelAt(v, p[0], p[1], W, H, pick.iw, pick.ih);
        for (let j = 0; j < N; j++) {
            for (let i = 0; i < N; i++) {
                const x = Math.min(pick.iw - 1, Math.max(0, cx + i - mid)), y = Math.min(pick.ih - 1, Math.max(0, cy + j - mid));
                const [r, g, b] = rgb(x, y);
                cells[j * N + i].set_background_color(new Cogl.Color({red: r, green: g, blue: b, alpha: 255}));
            }
        }
        const hex = hexColor(rgb(cx, cy));
        hexL.text = hex;
        swatch.set_background_color(Cogl.Color.from_string(hex)[1]);
        // Beside the pointer, flipped to the other side near an edge, and always M px inside the box
        const off = 16, clampTo = (a, lo, hi) => Math.min(hi, Math.max(lo, a));
        const lx = p[0] + off + D > W - M ? p[0] - off - D : p[0] + off, ly = p[1] + off + D > H - M ? p[1] - off - D : p[1] + off;
        loupe.set_position(Math.round(clampTo(lx, M, W - M - D)), Math.round(clampTo(ly, M, H - M - D)));
        loupe.visible = !press?.drag;
    };
    let later = 0;
    const queue = () => {
        later ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => { later = 0; render(); return GLib.SOURCE_REMOVE; });
    };
    const local = ev => {
        const [x, y] = ev.get_coords();
        const [ok, lx, ly] = box.transform_stage_point(x, y);
        return ok ? [Math.min(W - 1, Math.max(0, lx)), Math.min(H - 1, Math.max(0, ly))] : p;
    };

    crosshair(box);
    box.connect('leave-event', () => {
        if (press || gone) return Clutter.EVENT_PROPAGATE;
        p = null;
        queue();
        return Clutter.EVENT_PROPAGATE;
    });
    box.connect('motion-event', (_a, ev) => {
        p = local(ev);
        if (press && (press.drag || Math.hypot(p[0] - press.x, p[1] - press.y) > PICK.drag)) {
            press.drag = true;
            v = clampView({zoom: v.zoom, ox: press.ox + p[0] - press.x, oy: press.oy + p[1] - press.y}, W, H);
            place();
        }
        queue();
        return Clutter.EVENT_STOP;
    });
    box.connect('button-press-event', (_a, ev) => {
        if (ev.get_button() !== Clutter.BUTTON_PRIMARY) return Clutter.EVENT_PROPAGATE;
        p = local(ev);
        press = {x: p[0], y: p[1], ox: v.ox, oy: v.oy, drag: false};
        return Clutter.EVENT_STOP;
    });
    box.connect('button-release-event', (_a, ev) => {
        if (ev.get_button() !== Clutter.BUTTON_PRIMARY || !press) return Clutter.EVENT_PROPAGATE;
        const was = press;
        press = null;
        p = local(ev);
        if (!was.drag) { onPick(hexAt(p)); return Clutter.EVENT_STOP; }
        queue();
        return Clutter.EVENT_STOP;
    });
    box.connect('scroll-event', (_a, ev) => {
        p = local(ev);
        const dir = ev.get_scroll_direction();
        let f = 1;
        if (dir === Clutter.ScrollDirection.UP) f = PICK.step;
        else if (dir === Clutter.ScrollDirection.DOWN) f = 1 / PICK.step;
        else if (dir === Clutter.ScrollDirection.SMOOTH) f = Math.pow(PICK.step, -ev.get_scroll_delta()[1]);
        if (f === 1) return Clutter.EVENT_STOP;
        v = zoomAt(v, v.zoom * f, p[0], p[1], W, H);
        place();
        queue();
        return Clutter.EVENT_STOP;
    });
    page.connect('destroy', () => {
        if (later) global.compositor.get_laters().remove(later);
        later = 0;
    });
    // Keys: arrows move the reading by a pixel of the box, Return picks it
    page.hooks.keys = ev => {
        const k = ev.get_key_symbol();
        if (k === Clutter.KEY_Return || k === Clutter.KEY_KP_Enter || k === Clutter.KEY_space) { onPick(hexAt(p ?? [W / 2, H / 2])); return true; }
        const d = {[Clutter.KEY_Left]: [-1, 0], [Clutter.KEY_Right]: [1, 0], [Clutter.KEY_Up]: [0, -1], [Clutter.KEY_Down]: [0, 1]}[k];
        if (!d) return false;
        const q = p ?? [W / 2, H / 2];
        p = [Math.min(W - 1, Math.max(0, q[0] + d[0])), Math.min(H - 1, Math.max(0, q[1] + d[1]))];
        render();
        return true;
    };
    // Test hooks: the view, the colour at a box point
    page.hooks.pick = {box, img, loupe, view: () => v, hexAt, W, H};
    place();
    return page;
}
