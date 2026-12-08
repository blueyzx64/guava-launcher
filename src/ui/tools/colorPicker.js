import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Disposer} from '../../lib/disposer.js';
import {hexColor} from '../../model/color.js';
import {crosshair, cursorShield} from '../imagePick.js';
import {escapeCancels, keepKeys} from '../../lib/keepKeys.js';
import {inkMode} from '../../model/ink.js';
import {setGlass} from '../glass/glassView.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot', 'screenshot_finish');

const OFFSET = 18; // the swatch sits this far right of and below the pointer
const LOUPE = 9; // pixels across the loupe
const CELL = 8; // px per magnified pixel

/**
 * Color picker: the screen is captured once before the overlay shows (the island hidden for that frame) and the pointer reads that
 * picture. A click copies the hex, Escape or a right click stops. One pick per start.
 */
export class ColorPicker {
    /** @param {{disposer:object, activities:object, onChange:()=>void, notify:(msg:string, color?:string)=>void}} o */
    constructor({disposer, activities, onChange, notify}) {
        this._activities = activities;
        this._onChange = onChange;
        this._notify = notify;
        this._running = false;
        this._token = 0;
        this._run = null;
        disposer.add(() => this._teardown());
    }

    get running() { return this._running; }

    _dropShield() {
        this._shieldOff?.();
        this._shieldOff = null;
    }

    start() {
        if (this._running) return;
        this._running = true;
        this._activities.startTool('color');
        this._onChange();
        this._escOff = escapeCancels(() => this.stop());
        this._shieldOff = cursorShield(() => this.stop());
        this._capture(++this._token);
    }

    stop() {
        if (!this._running) return;
        this._teardown();
        this._onChange();
    }

    _teardown() {
        if (!this._running) return;
        this._running = false;
        this._token++;
        if (this._later) { global.compositor.get_laters().remove(this._later); this._later = 0; }
        this._escOff?.();
        this._escOff = null;
        this._dropShield();
        this._run?.dispose();
        this._run = null;
        this._pix = null;
        this._activities.endTool('color');
    }

    async _capture(token) {
        let pixbuf;
        try {
            const stream = Gio.MemoryOutputStream.new_resizable();
            await new Shell.Screenshot().screenshot(false, stream);
            stream.close(null);
            // Decoded off the main loop: a full-screen PNG decode held up the tool's first frame
            const input = Gio.MemoryInputStream.new_from_bytes(stream.steal_as_bytes());
            pixbuf = await new Promise((resolve, reject) => GdkPixbuf.Pixbuf.new_from_stream_async(input, null, (_s, res) => {
                try { resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(res)); } catch (e) { reject(e); }
            }));
        } catch (e) {
            if (token !== this._token) return;
            console.error(`guava-launcher: color picker capture failed: ${e}`);
            this._notify('Could not capture the screen');
            this.stop();
            return;
        }
        if (token !== this._token) return;
        this._begin(pixbuf);
    }

    _at(x, y) {
        const p = this._pix;
        const px = Math.min(p.maxX, Math.max(0, Math.round(x * p.ratio))), py = Math.min(p.maxY, Math.max(0, Math.round(y * p.ratio)));
        const o = py * p.stride + px * p.channels;
        return [p.data[o], p.data[o + 1], p.data[o + 2]];
    }

    _begin(pixbuf) {
        this._escOff?.();
        this._escOff = null;
        this._pix = {data: pixbuf.get_pixels(), stride: pixbuf.get_rowstride(), channels: pixbuf.get_n_channels(),
            ratio: pixbuf.get_width() / global.stage.width, maxX: pixbuf.get_width() - 1, maxY: pixbuf.get_height() - 1};
        const run = this._run = new Disposer();
        const o = this._overlay = new St.Widget({style_class: 'gl-color-overlay', reactive: true, can_focus: true,
            x: 0, y: 0, width: global.stage.width, height: global.stage.height, accessible_name: 'Color picker'});
        Main.layoutManager.addTopChrome(o);
        run.add(() => { Main.layoutManager.removeChrome(o); o.destroy(); this._overlay = null; });

        // The loupe: LOUPE x LOUPE cells, the middle one ringed; under it the swatch and the hex
        const card = this._card = new St.BoxLayout({style_class: 'gl-color-card', orientation: Clutter.Orientation.VERTICAL, reactive: false});
        setGlass(card, inkMode());
        const grid = new St.Widget({layout_manager: new Clutter.FixedLayout(), style_class: 'gl-color-loupe', width: LOUPE * CELL, height: LOUPE * CELL});
        this._cells = [];
        for (let j = 0; j < LOUPE; j++) {
            for (let i = 0; i < LOUPE; i++) {
                const c = new St.Widget({x: i * CELL, y: j * CELL, width: CELL, height: CELL});
                grid.add_child(c);
                this._cells.push(c);
            }
        }
        const mid = Math.floor(LOUPE / 2);
        grid.add_child(new St.Widget({style_class: 'gl-color-aim', x: mid * CELL - 1, y: mid * CELL - 1, width: CELL + 2, height: CELL + 2}));
        card.add_child(grid);
        const row = new St.BoxLayout({style_class: 'gl-color-row'});
        this._swatch = new St.Widget({style_class: 'gl-color-swatch', y_align: Clutter.ActorAlign.CENTER});
        this._hex = new St.Label({style_class: 'gl-color-hex', y_align: Clutter.ActorAlign.CENTER});
        row.add_child(this._swatch);
        row.add_child(this._hex);
        card.add_child(row);
        o.add_child(card);

        o.connect('key-press-event', (_a, ev) => {
            const k = ev.get_key_symbol();
            if (k === Clutter.KEY_Escape) { this.stop(); return Clutter.EVENT_STOP; }
            if (k === Clutter.KEY_Return || k === Clutter.KEY_KP_Enter || k === Clutter.KEY_space) { this._pick(); return Clutter.EVENT_STOP; }
            // Arrow keys nudge the pointer's reading by a pixel
            const d = {[Clutter.KEY_Left]: [-1, 0], [Clutter.KEY_Right]: [1, 0], [Clutter.KEY_Up]: [0, -1], [Clutter.KEY_Down]: [0, 1]}[k];
            if (d && this._p) { this._p = [this._p[0] + d[0], this._p[1] + d[1]]; this._render(); return Clutter.EVENT_STOP; }
            return Clutter.EVENT_PROPAGATE;
        });
        o.connect('motion-event', (_a, ev) => {
            this._p = ev.get_coords().map(Math.round);
            this._later ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => { this._later = 0; this._render(); return GLib.SOURCE_REMOVE; });
            return Clutter.EVENT_STOP;
        });
        o.connect('button-press-event', (_a, ev) => {
            if (ev.get_button() === Clutter.BUTTON_PRIMARY) { this._p = ev.get_coords().map(Math.round); this._pick(); } else this.stop();
            return Clutter.EVENT_STOP;
        });

        this._grab = Main.pushModal(o, {actionMode: Shell.ActionMode.POPUP});
        if (!this._grab) { this.stop(); return; }
        run.add(() => { if (this._grab) Main.popModal(this._grab); this._grab = null; });
        const keys = this._keys = keepKeys(o, () => Boolean(this._grab));
        run.add(() => keys.remove());
        run.connect(Main.overview, 'showing', () => this.stop());
        crosshair(o);
        this._dropShield();
        o.grab_key_focus();
        const [x, y] = global.get_pointer();
        this._p = [x, y];
        this._render();
    }

    _render() {
        if (!this._p || !this._pix) return;
        const [x, y] = this._p, mid = Math.floor(LOUPE / 2);
        for (let j = 0; j < LOUPE; j++) {
            for (let i = 0; i < LOUPE; i++) {
                const [r, g, b] = this._at(x + i - mid, y + j - mid);
                this._cells[j * LOUPE + i].set_background_color(new Cogl.Color({red: r, green: g, blue: b, alpha: 255}));
            }
        }
        const hex = hexColor(this._at(x, y));
        this._swatch.set_style(`background-color: ${hex};`);
        this._hex.text = hex;
        // Beside the pointer, flipped to stay on the screen
        const [cw, ch] = [this._card.width || 120, this._card.height || 110];
        const W = global.stage.width, H = global.stage.height;
        const cx = x + OFFSET + cw > W ? x - OFFSET - cw : x + OFFSET, cy = y + OFFSET + ch > H ? y - OFFSET - ch : y + OFFSET;
        this._card.set_position(Math.round(cx), Math.round(cy));
    }

    /** A colour picked elsewhere (a picture's picker): copied, and the pill says so on the colour. */
    copied(hex) {
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, hex);
        this._notify(`Copied ${hex}`, hex);
    }

    _pick() {
        if (!this._p || !this._pix) return;
        const hex = hexColor(this._at(...this._p));
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, hex);
        this.stop();
        this._notify(`Copied ${hex}`, hex);
    }
}
