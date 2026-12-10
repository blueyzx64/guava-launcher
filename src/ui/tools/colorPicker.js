import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Disposer} from '../../lib/disposer.js';
import {hexColor} from '../../model/color.js';
import {crosshair} from '../imagePick.js';
import {keepKeys} from '../../lib/keepKeys.js';
import {inkMode} from '../../model/ink.js';
import {setGlass} from '../glass/glassView.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot_stage_to_content');
Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

const OFFSET = 18; // the swatch sits this far right of and below the pointer
const LOUPE = 9; // pixels across the loupe
const CELL = 8; // px per magnified pixel

/**
 * Color picker: shows at once; the loupe magnifies a still of the screen taken by the GPU, the hex is read from the screen under the
 * pointer. A click copies the hex, Escape or a right click stops. One pick per start.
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

    start() {
        if (this._running) return;
        this._running = true;
        this._activities.startTool('color');
        this._onChange();
        this._begin(++this._token);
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
        this._run?.dispose();
        this._run = null;
        this._hexNow = null;
        this._activities.endTool('color');
    }

    /** The overlay takes the pointer at once; the loupe shows a still of the screen as soon as the GPU has copied it (a frame). */
    _begin(token) {
        const run = this._run = new Disposer();
        const o = this._overlay = new St.Widget({style_class: 'gl-color-overlay', reactive: true, can_focus: true,
            x: 0, y: 0, width: global.stage.width, height: global.stage.height, accessible_name: 'Color picker'});
        Main.layoutManager.addTopChrome(o);
        run.add(() => { Main.layoutManager.removeChrome(o); o.destroy(); this._overlay = null; });

        // The loupe: the still, CELL times larger, moved so the pixel under the pointer is in the middle cell, which is ringed
        const card = this._card = new St.BoxLayout({style_class: 'gl-color-card', orientation: Clutter.Orientation.VERTICAL, reactive: false, opacity: 0});
        setGlass(card, inkMode());
        const grid = new St.Widget({style_class: 'gl-color-loupe', width: LOUPE * CELL, height: LOUPE * CELL, clip_to_allocation: true});
        this._still = new Clutter.Actor({width: global.stage.width * CELL, height: global.stage.height * CELL});
        this._still.set_content_scaling_filters(Clutter.ScalingFilter.NEAREST, Clutter.ScalingFilter.NEAREST);
        grid.add_child(this._still);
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
        o.grab_key_focus();
        const [x, y] = global.get_pointer();
        this._p = [x, y];
        this._render();
        this._shoot(token);
    }

    async _shoot(token) {
        try {
            const [content] = await new Shell.Screenshot().screenshot_stage_to_content();
            if (token !== this._token) return;
            this._still.set_content(content);
            this._card.opacity = 255;
        } catch (e) {
            if (token !== this._token) return;
            console.error(`guava-launcher: color picker capture failed: ${e}`);
            this._notify('Could not capture the screen');
            this.stop();
        }
    }

    /** The colour of the screen at (x, y), as GNOME's own picker reads it. */
    async _hexAt(x, y) {
        const [color] = await new Shell.Screenshot().pick_color(x, y);
        return hexColor([color.red, color.green, color.blue]);
    }

    _render() {
        if (!this._p) return;
        const [x, y] = this._p, mid = Math.floor(LOUPE / 2);
        this._still.set_position((mid - x) * CELL, (mid - y) * CELL);
        // Beside the pointer, flipped to stay on the screen
        const [cw, ch] = [this._card.width || 120, this._card.height || 110];
        const W = global.stage.width, H = global.stage.height;
        const cx = x + OFFSET + cw > W ? x - OFFSET - cw : x + OFFSET, cy = y + OFFSET + ch > H ? y - OFFSET - ch : y + OFFSET;
        this._card.set_position(Math.round(cx), Math.round(cy));
        // One reading at a time; the latest position is read when it is back
        if (this._reading) { this._again = true; return; }
        this._reading = true;
        const token = this._token;
        this._hexAt(x, y).then(hex => {
            if (token !== this._token) return;
            this._hexNow = hex;
            if (this._swatch.get_style() !== `background-color: ${hex};`) this._swatch.set_style(`background-color: ${hex};`);
            this._hex.text = hex;
        }).catch(e => console.warn(`guava-launcher: color picker: ${e.message}`)).finally(() => {
            this._reading = false;
            if (this._again && token === this._token) { this._again = false; this._render(); }
        });
    }

    /** A colour picked elsewhere (a picture's picker): copied, and the pill says so on the colour. */
    copied(hex) {
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, hex);
        this._notify(`Copied ${hex}`, hex);
    }

    async _pick() {
        if (!this._p) return;
        const [x, y] = this._p, token = this._token;
        let hex;
        try { hex = await this._hexAt(x, y); } catch (e) { console.warn(`guava-launcher: color picker: ${e.message}`); hex = this._hexNow; }
        if (token !== this._token || !hex) return;
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, hex);
        this.stop();
        this._notify(`Copied ${hex}`, hex);
    }
}
