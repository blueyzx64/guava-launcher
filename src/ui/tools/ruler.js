import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GdkPixbuf from 'gi://GdkPixbuf';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Disposer} from '../../lib/disposer.js';
import {ICON} from '../../model/icons.js';
import {crosshair, cursorShield} from '../imagePick.js';
import {MODES, RulerState, edidWidthMm, measurementText, mmPerPx, windowsOnly} from '../../model/ruler.js';
import {icon} from '../icon.js';
import {escapeCancels, keepKeys} from '../../lib/keepKeys.js';
import {inkMode} from '../../model/ink.js';
import {setGlass} from '../glass/glassView.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot', 'screenshot_finish');

const TOOLBAR_Y = 56;
const LABEL_OFFSET = 16;
const CAP = 9; // px across each line's ends
const COPIED_MS = 700; // how long the label says it copied
const MODE_LABELS = {spacing: 'Spacing', bounds: 'Bounds', horizontal: 'Horizontal', vertical: 'Vertical'};

/** Physical width in mm of a monitor, read from the EDID the kernel exposes for its connector; 0 if unknown. */
function monitorWidthMm(index) {
    try {
        const logical = global.backend.get_monitor_manager().get_logical_monitors().find(l => l.get_number() === index);
        const connector = logical?.get_monitors()[0]?.get_connector();
        if (!connector) return 0;
        const dir = Gio.File.new_for_path('/sys/class/drm');
        const suffix = `-${connector}`;
        for (const info of dir.enumerate_children('standard::name', Gio.FileQueryInfoFlags.NONE, null)) {
            const name = info.get_name();
            if (!/^card\d+-/.test(name) || !name.endsWith(suffix)) continue;
            const [, bytes] = GLib.file_get_contents(GLib.build_filenamev(['/sys/class/drm', name, 'edid']));
            return edidWidthMm(bytes);
        }
    } catch { /* no EDID (virtual monitor, no permission): the caller falls back to 96 DPI */ }
    return 0;
}

/**
 * Screen ruler. The screen is captured before the overlay appears and only the windows' pixels are read, so the edges belong to the
 * windows (model/ruler.js). The overlay hides while the overview is up.
 */
export class Ruler {
    /** @param {{disposer:object, activities:object, onChange:()=>void, notify:(msg:string)=>void}} o */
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
        this._activities.startTool('ruler');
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
        if (this._motionLater) { global.compositor.get_laters().remove(this._motionLater); this._motionLater = 0; }
        if (this._copiedId) { GLib.Source.remove(this._copiedId); this._copiedId = 0; }
        this._escOff?.();
        this._escOff = null;
        this._dropShield();
        this._run?.dispose();
        this._run = null;
        this._state = null;
        this._motion = null;
        this._activities.endTool('ruler');
    }

    async _capture(token) {
        const index = global.display.get_current_monitor();
        let pixbuf;
        try {
            this._rects = this._windowRects(index);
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
            console.error(`guava-launcher: ruler capture failed: ${e}`);
            this._notify('Could not capture the screen');
            this.stop();
            return;
        }
        if (token !== this._token) return;
        this._begin(index, pixbuf);
    }

    /** The windows on this monitor's workspace as drawn (frames, no shadows), in monitor px: the only pixels the ruler reads. */
    _windowRects(index) {
        const m = Main.layoutManager.monitors[index], ws = global.workspace_manager.get_active_workspace();
        return global.get_window_actors().map(a => a.meta_window).filter(w => w && !w.minimized && w.showing_on_its_workspace() &&
            w.get_window_type() !== Meta.WindowType.DESKTOP && (w.is_on_all_workspaces() || w.located_on_workspace(ws)))
            .map(w => w.get_frame_rect()).map(f => ({x: f.x - m.x, y: f.y - m.y, w: f.width, h: f.height}))
            .filter(r => r.x < m.width && r.y < m.height && r.x + r.w > 0 && r.y + r.h > 0);
    }

    _begin(index, pixbuf) {
        this._escOff?.();
        this._escOff = null;
        const m = Main.layoutManager.monitors[index];
        const ratio = pixbuf.get_width() / global.stage.width;
        const pixels = pixbuf.get_pixels(), stride = pixbuf.get_rowstride(), channels = pixbuf.get_n_channels();
        const maxX = pixbuf.get_width() - 1, maxY = pixbuf.get_height() - 1;
        this._monitor = m;
        this._mmPerPx = mmPerPx(monitorWidthMm(index), m.width);
        this._state = new RulerState({
            width: m.width, height: m.height,
            getPixel: windowsOnly((x, y) => {
                const o = Math.min(maxY, Math.round((m.y + y) * ratio)) * stride + Math.min(maxX, Math.round((m.x + x) * ratio)) * channels;
                return [pixels[o], pixels[o + 1], pixels[o + 2]];
            }, this._rects ?? []),
        });
        const run = this._run = new Disposer();
        this._build(run);
        this._grab = Main.pushModal(this._overlay, {actionMode: Shell.ActionMode.POPUP});
        if (!this._grab) { this.stop(); return; }
        run.add(() => this._popGrab());
        const keys = this._keys = keepKeys(this._overlay, () => Boolean(this._grab));
        run.add(() => keys.remove());
        run.connect(Main.overview, 'showing', () => this._setShown(false));
        run.connect(Main.overview, 'hidden', () => this._setShown(true));
        this._setShown(!Main.overview.visible);
        this._dropShield();
        this._hoverAtPointer();
    }

    _popGrab() {
        if (!this._grab) return;
        Main.popModal(this._grab);
        this._grab = null;
    }

    _setShown(on) {
        if (!this._running || !this._overlay) return;
        if (on) {
            this._grab ??= Main.pushModal(this._overlay, {actionMode: Shell.ActionMode.POPUP});
            if (!this._grab) { this.stop(); return; }
            this._overlay.show();
            this._overlay.grab_key_focus();
        } else {
            this._popGrab();
            this._overlay.hide();
        }
    }

    _build(run) {
        const m = this._monitor;
        const o = this._overlay = new St.Widget({style_class: 'gl-ruler-overlay', reactive: true, can_focus: true,
            x: m.x, y: m.y, width: m.width, height: m.height, accessible_name: 'Screen ruler'});
        Main.layoutManager.addTopChrome(o);
        run.add(() => { Main.layoutManager.removeChrome(o); o.destroy(); this._overlay = null; });
        crosshair(o);

        const part = style => { const w = new St.Widget({style_class: style, visible: false}); o.add_child(w); return w; };
        this._hline = part('gl-ruler-line');
        this._vline = part('gl-ruler-line');
        this._caps = {l: part('gl-ruler-line'), r: part('gl-ruler-line'), t: part('gl-ruler-line'), b: part('gl-ruler-line')};
        this._box = part('gl-ruler-box');
        // Not a control: a click anywhere copies, so the label never catches a press
        this._label = new St.Label({style_class: 'gl-ruler-label', visible: false, reactive: false});
        o.add_child(this._label);
        this._bar = this._buildToolbar();
        o.add_child(this._bar);

        o.connect('key-press-event', (_a, ev) => this._key(ev));
        // Only presses on the bare overlay measure. The toolbar is checked by its box too: a press on its padding, gaps or
        // rounded edge is a press on the bar
        const onBar = ev => { const [x, y] = ev.get_coords(); const b = this._bar, [bx, by] = b.get_transformed_position(), [bw, bh] = b.get_transformed_size();
            return x >= bx - 6 && x <= bx + bw + 6 && y >= by - 6 && y <= by + bh + 6; };
        const onOverlay = ev => (global.stage.get_event_actor?.(ev) ?? ev.get_source?.()) === o && !onBar(ev);
        o.connect('button-press-event', (_a, ev) => {
            // A press on a control goes on to it (stopping it here would cancel the button's click gesture)
            if (!onOverlay(ev)) return Clutter.EVENT_PROPAGATE;
            if (ev.get_button() !== Clutter.BUTTON_PRIMARY) return Clutter.EVENT_STOP;
            // Line modes: a click copies and the lines keep following the pointer; bounds: a drag starts
            const at = this._state.press(...this._local(ev));
            if (at) this._copy(at);
            this._render();
            return Clutter.EVENT_STOP;
        });
        // Motion is measured once per frame (the last position)
        o.connect('motion-event', (_a, ev) => {
            // Over the label or the toolbar nothing is re-measured (redrawing under a button would cancel its click)
            if (!this._state?.held && !onOverlay(ev)) return Clutter.EVENT_PROPAGATE;
            this._motion = this._local(ev);
            this._motionLater ||= global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
                this._motionLater = 0;
                if (!this._state || !this._motion) return GLib.SOURCE_REMOVE;
                if (this._state.held) this._state.drag(...this._motion); else this._state.hover(...this._motion);
                this._render();
                return GLib.SOURCE_REMOVE;
            });
            return Clutter.EVENT_STOP;
        });
        o.connect('button-release-event', (_a, ev) => {
            if (!this._state.held) return Clutter.EVENT_PROPAGATE;
            if (onOverlay(ev)) this._state.drag(...this._local(ev));
            const box = this._state.release();
            if (box) this._copy(box);
            this._render();
            return Clutter.EVENT_STOP;
        });
    }

    _buildToolbar() {
        const bar = new St.BoxLayout({style_class: 'gl-ruler-toolbar', y: TOOLBAR_Y, reactive: true});
        setGlass(bar, inkMode());
        // Centred on a whole pixel (an AlignConstraint can land on x.5 and blur the text and borders)
        bar.connect('notify::width', () => { bar.x = Math.round((this._monitor.width - bar.width) / 2); });
        this._modeButtons = new Map();
        MODES.forEach((mode, i) => {
            const b = new St.Button({style_class: 'gl-ruler-btn', label: `${i + 1}  ${MODE_LABELS[mode]}`, accessible_name: `${MODE_LABELS[mode]} (${i + 1})`,
                reactive: true, can_focus: true, checked: mode === this._state.mode});
            b.connect('clicked', () => this._setMode(mode));
            bar.add_child(b);
            this._modeButtons.set(mode, b);
        });
        const close = new St.Button({style_class: 'gl-ruler-btn gl-ruler-close', accessible_name: 'Close screen ruler', reactive: true, can_focus: true,
            child: icon(ICON.close, {size: 14, color: '#e1e6ea', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER})});
        close.connect('clicked', () => this.stop());
        bar.add_child(close);
        return bar;
    }

    _local(ev) {
        const [x, y] = ev.get_coords();
        return [x - this._monitor.x, y - this._monitor.y];
    }

    _hoverAtPointer() {
        const [x, y] = global.get_pointer();
        this._state.hover(x - this._monitor.x, y - this._monitor.y);
        this._render();
    }

    _setMode(mode) {
        if (!this._state.setMode(mode)) return;
        for (const [k, b] of this._modeButtons) b.checked = k === mode;
        this._hoverAtPointer();
    }

    _key(ev) {
        const sym = ev.get_key_symbol();
        if (sym === Clutter.KEY_Escape) {
            if (this._state.clear()) this._hoverAtPointer(); else this.stop();
            return Clutter.EVENT_STOP;
        }
        const mode = MODES[sym - Clutter.KEY_1];
        if (mode) { this._setMode(mode); return Clutter.EVENT_STOP; }
        return Clutter.EVENT_PROPAGATE;
    }

    _copy(m) {
        const text = measurementText(m, this._mmPerPx);
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, text);
        this._notify(`Copied ${text}`);
        this._label.add_style_class_name('gl-ruler-label-copied');
        if (this._copiedId) GLib.Source.remove(this._copiedId);
        this._copiedId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, COPIED_MS, () => {
            this._copiedId = 0;
            this._label?.remove_style_class_name('gl-ruler-label-copied');
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Draws the measurement under the pointer, or the dragged box (bounds). Coordinates are monitor-relative. */
    _render() {
        const s = this._state, m = s.shown, c = this._caps;
        const want = new Set();
        if (m?.mode === 'bounds') want.add(this._box);
        else if (m) {
            if (m.mode !== 'vertical') { want.add(this._hline); want.add(c.l); want.add(c.r); }
            if (m.mode !== 'horizontal') { want.add(this._vline); want.add(c.t); want.add(c.b); }
        }
        if (m) want.add(this._label);
        for (const w of [this._hline, this._vline, this._box, this._label, ...Object.values(c)]) if (w.visible !== want.has(w)) w.visible = want.has(w);
        if (!m) return;
        const line = (w, x, y, width, height) => w.set({x, y, width, height});
        const half = Math.floor(CAP / 2);
        if (m.mode === 'bounds') {
            this._box.set({x: m.x1, y: m.y1, width: Math.max(1, m.x2 - m.x1), height: Math.max(1, m.y2 - m.y1)});
        } else {
            if (m.mode !== 'vertical') {
                line(this._hline, m.x1, m.cy, m.x2 - m.x1, 1);
                line(c.l, m.x1, m.cy - half, 1, CAP);
                line(c.r, m.x2 - 1, m.cy - half, 1, CAP);
            }
            if (m.mode !== 'horizontal') {
                line(this._vline, m.cx, m.y1, 1, m.y2 - m.y1);
                line(c.t, m.cx - half, m.y1, CAP, 1);
                line(c.b, m.cx - half, m.y2 - 1, CAP, 1);
            }
        }
        const text = measurementText(m, this._mmPerPx);
        if (this._label.text !== text) this._label.text = text;
        const [w, h] = this._label.get_preferred_size().slice(2);
        const mon = this._monitor;
        this._label.set_position(Math.round(Math.min(m.cx + LABEL_OFFSET, mon.width - w)), Math.round(Math.min(m.cy + LABEL_OFFSET, mon.height - h)));
    }
}
