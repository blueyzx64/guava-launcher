import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ICON} from '../../model/icons.js';
import {charCountLabel, formatOcrText, normaliseRect, tesseractArgv} from '../../model/ocr.js';
import {icon} from '../icon.js';
import {keepKeys} from '../../lib/keepKeys.js';
import {inkMode} from '../../model/ink.js';
import {setGlass} from '../glass/glassView.js';

Gio._promisify(Shell.Screenshot.prototype, 'screenshot_area', 'screenshot_area_finish');
Gio._promisify(Gio.Subprocess.prototype, 'communicate_utf8_async', 'communicate_utf8_finish');

const TOOLBAR_Y = 56;
const CARD_W = 360;
const TEXT_MAX_H = 180;
const CARD_GAP = 10;
const SCAN_MS = 700;
const MISSING = Symbol('tesseract missing');

/**
 * Text capture: drag a region on a dimmed overlay (or "Copy all text"); it is grabbed with Shell.Screenshot, read by tesseract
 * and copied. States: idle, drawing, reading, result.
 */
export class Ocr {
    constructor({disposer, activities, onChange, notify, copy = null}) {
        // The text read goes to the clipboard: through `copy` (the copy alert says so), else a plain write and a toast
        this._copy = copy ?? (t => { St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, t); notify(charCountLabel(t)); });
        this._activities = activities;
        this._onChange = onChange;
        this._notify = notify;
        this._running = false;
        this._state = 'idle';
        this._token = 0;
        this._reads = new Set();
        disposer.add(() => this._teardown());
        disposer.add(() => { for (const c of this._reads) c.cancel(); this._reads.clear(); });
    }

    get running() { return this._running; }

    start() {
        if (this._running) return;
        const i = global.display.get_current_monitor();
        this._monitor = Main.layoutManager.monitors[i];
        this._build();
        this._running = true;
        this._grab = Main.pushModal(this._overlay, {actionMode: Shell.ActionMode.POPUP});
        if (!this._grab) { this._teardown(); return; }
        this._overlay.grab_key_focus();
        this._keys = keepKeys(this._overlay, () => Boolean(this._grab));
        this._overviewIds = [
            Main.overview.connect('showing', () => this._setShown(false)),
            Main.overview.connect('hidden', () => this._setShown(true)),
        ];
        this._setShown(!Main.overview.visible);
        this._activities.startTool('ocr');
        this._onChange();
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
        this._cancel?.cancel();
        this._cancel = null;
        for (const id of this._overviewIds ?? []) Main.overview.disconnect(id);
        this._overviewIds = null;
        this._keys?.remove();
        this._keys = null;
        this._popGrab();
        Main.layoutManager.removeChrome(this._overlay);
        this._overlay.destroy();
        this._overlay = null;
        this._state = 'idle';
        this._activities.endTool('ocr');
    }

    _popGrab() {
        if (!this._grab) return;
        Main.popModal(this._grab);
        this._grab = null;
    }

    _setShown(on) {
        if (!this._running) return;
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

    _build() {
        const m = this._monitor;
        const o = this._overlay = new St.Widget({style_class: 'gl-ocr-overlay', reactive: true, can_focus: true,
            x: m.x, y: m.y, width: m.width, height: m.height, accessible_name: 'Text capture'});
        Main.layoutManager.addTopChrome(o);

        this._hint = new St.Label({style_class: 'gl-ocr-hint', text: 'Draw a region to copy text'});
        this._centre(this._hint, true);
        o.add_child(this._hint);

        this._selection = new St.Widget({style_class: 'gl-ocr-selection', visible: false});
        this._scan = new St.Widget({style_class: 'gl-ocr-scan', visible: false, height: 2});
        this._selection.add_child(this._scan);
        o.add_child(this._selection);

        o.add_child(this._buildToolbar());
        o.add_child(this._buildCard());

        o.connect('key-press-event', (_a, ev) => {
            if (ev.get_key_symbol() !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
            if (this._state === 'idle') this.stop();
            else this._reset();
            return Clutter.EVENT_STOP;
        });
        // Only presses on the dim itself start a region
        o.connect('button-press-event', (_a, ev) => ((global.stage.get_event_actor?.(ev) ?? ev.get_source?.()) === o ? this._press(ev) : Clutter.EVENT_PROPAGATE));
        o.connect('motion-event', (_a, ev) => this._motion(ev));
        o.connect('button-release-event', (_a, ev) => this._release(ev));
    }

    _buildToolbar() {
        const bar = new St.BoxLayout({style_class: 'gl-ocr-toolbar', y: TOOLBAR_Y, reactive: true});
        setGlass(bar, inkMode());
        this._centre(bar, false);
        const button = (label, onClick, extra = {}) => {
            const b = new St.Button({style_class: 'gl-ocr-btn', label, accessible_name: label, reactive: true, can_focus: true, ...extra});
            if (onClick) b.connect('clicked', onClick);
            bar.add_child(b);
            return b;
        };
        button('Region', () => this._reset());
        button('Copy all text', () => this._copyAll());
        this._keep = button('Keep line breaks', null, {toggle_mode: true, checked: true});
        // Toggling after a read reformats the text that was read (and copies it again)
        this._keep.connect('notify::checked', () => { if (this._state === 'result' && this._raw != null) this._showResult(this._raw); });
        const close = new St.Button({style_class: 'gl-ocr-btn gl-ocr-close', accessible_name: 'Close text capture', reactive: true, can_focus: true,
            child: icon(ICON.close, {size: 14, color: '#e1e6ea', fill: true})});
        close.connect('clicked', () => this.stop());
        bar.add_child(close);
        return bar;
    }

    /** Centred on whole pixels (an AlignConstraint can land on x.5, which blurs text and borders). */
    _centre(actor, vertically) {
        const place = () => {
            const m = this._monitor;
            actor.x = Math.round((m.width - actor.width) / 2);
            if (vertically) actor.y = Math.round((m.height - actor.height) / 2);
        };
        actor.connect('notify::width', place);
        if (vertically) actor.connect('notify::height', place);
    }

    _buildCard() {
        const card = this._card = new St.BoxLayout({style_class: 'gl-ocr-card', orientation: Clutter.Orientation.VERTICAL, visible: false, width: CARD_W, reactive: true});
        setGlass(card, inkMode());
        this._text = new St.Label({style_class: 'gl-ocr-text'});
        this._text.clutter_text.set({line_wrap: true, line_wrap_mode: Pango.WrapMode.WORD_CHAR, ellipsize: Pango.EllipsizeMode.NONE});
        const scroll = this._scroll = new St.ScrollView({style_class: 'gl-ocr-scroll', hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true, x_expand: true});
        const box = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        box.add_child(this._text);
        scroll.set_child(box);
        card.add_child(scroll);
        const row = new St.BoxLayout({style_class: 'gl-ocr-card-row'});
        const again = new St.Button({style_class: 'gl-ocr-card-btn', label: 'Select again', accessible_name: 'Select again', reactive: true, can_focus: true});
        again.connect('clicked', () => this._reset());
        // The text is copied when it is read; Copy copies it again
        const copy = this._copyBtn = new St.Button({style_class: 'gl-ocr-card-btn gl-primary', label: 'Copy', accessible_name: 'Copy text', reactive: true, can_focus: true});
        copy.connect('clicked', () => {
            if (!this._result) return;
            this._copy(this._result);
        });
        row.add_child(copy);
        row.add_child(again);
        card.add_child(row);
        return card;
    }

    _press(ev) {
        if (ev.get_button() !== Clutter.BUTTON_PRIMARY || this._state === 'reading') return Clutter.EVENT_STOP;
        this._reset();
        const [x, y] = ev.get_coords();
        this._from = {x, y};
        this._state = 'drawing';
        this._hint.hide();
        return Clutter.EVENT_STOP;
    }

    _motion(ev) {
        if (this._state !== 'drawing') return Clutter.EVENT_PROPAGATE;
        const [x, y] = ev.get_coords();
        this._rect = normaliseRect(this._from, {x, y}, this._monitor);
        this._placeSelection();
        return Clutter.EVENT_STOP;
    }

    _release(ev) {
        if (this._state !== 'drawing') return Clutter.EVENT_PROPAGATE;
        const [x, y] = ev.get_coords();
        const rect = normaliseRect(this._from, {x, y}, this._monitor);
        if (!rect) { this._reset(); return Clutter.EVENT_STOP; }
        this._read(rect);
        return Clutter.EVENT_STOP;
    }

    _placeSelection() {
        const r = this._rect;
        this._selection.visible = !!r;
        if (r) this._selection.set({x: r.x - this._monitor.x, y: r.y - this._monitor.y, width: r.w, height: r.h});
    }

    _reset() {
        this._token++;
        this._cancel?.cancel();
        this._stopScan();
        this._state = 'idle';
        this._rect = null;
        this._selection.hide();
        this._card.hide();
        this._hint.show();
        this._reveal();
    }

    _reveal() {
        if (!this._overlay || Main.overview.visible) return;
        this._overlay.show();
        this._overlay.grab_key_focus();
    }

    _copyAll() {
        if (!this._running) return;
        const m = this._monitor;
        this._reset();
        this._read({x: m.x, y: m.y, w: m.width, h: m.height});
    }

    async _read(rect) {
        const token = ++this._token;
        const alive = () => this._running && token === this._token;
        const cancel = this._cancel = new Gio.Cancellable();
        this._state = 'reading';
        this._rect = rect;
        this._placeSelection();
        this._card.hide();
        const dir = GLib.build_filenamev([GLib.get_user_cache_dir(), 'guava-launcher']);
        const file = Gio.File.new_for_path(GLib.build_filenamev([dir, `ocr-${GLib.uuid_string_random()}.png`]));
        try {
            GLib.mkdir_with_parents(dir, 0o700);
            await this._grabArea(rect, file, alive);
            if (!alive()) return;
            this._reveal();
            this._startScan();
            const raw = await this._tesseract(file, cancel);
            if (!alive()) return;
            this._stopScan();
            this._showResult(raw);
        } catch (e) {
            if (!alive()) return;
            if (e === MISSING) {
                this._notify('Text capture needs tesseract');
                this.stop();
            } else {
                console.error(`guava-launcher: text capture failed: ${e}`);
                this._notify('Could not read text');
                this._reset();
            }
        } finally {
            try { file.delete(null); } catch { /* never written, or already gone */ }
            if (this._cancel === cancel) this._cancel = null;
        }
    }

    async _grabArea(rect, file, alive) {
        this._overlay.hide();
        await new Promise(resolve => {
            global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => { resolve(); return GLib.SOURCE_REMOVE; });
            global.stage.queue_redraw();
        });
        if (!alive()) return;
        const stream = file.replace(null, false, Gio.FileCreateFlags.PRIVATE, null);
        try {
            await new Shell.Screenshot().screenshot_area(rect.x, rect.y, rect.w, rect.h, stream);
        } finally {
            stream.close(null);
        }
    }

    /** Reads a picture file's text without the overlay, copies it and says so on the pill. `remove`: the file is ours, deleted once read. */
    async readFile(path, {remove = false} = {}) {
        const file = Gio.File.new_for_path(path);
        // The OCR orb shows while tesseract reads (1-5 s)
        const cancel = new Gio.Cancellable();
        this._reads.add(cancel);
        const orb = !this.running;
        if (orb) this._activities.startTool('ocr');
        try {
            const text = formatOcrText(await this._tesseract(file, cancel), {keepLineBreaks: true});
            if (!text) { this._notify('No text found'); return; }
            this._copy(text);
        } catch (e) {
            if (cancel.is_cancelled()) return;
            if (e === MISSING) this._notify('Text capture needs tesseract');
            else { console.error(`guava-launcher: text capture failed: ${e}`); this._notify('Could not read text'); }
        } finally {
            this._reads.delete(cancel);
            if (orb && !cancel.is_cancelled() && !this.running) this._activities.endTool('ocr');
            if (remove) try { file.delete(null); } catch { /* already gone */ }
        }
    }

    async _tesseract(file, cancel) {
        let proc;
        try {
            proc = new Gio.Subprocess({argv: tesseractArgv(file.get_path()),
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE});
            proc.init(null);
        } catch (e) {
            if (e.matches?.(GLib.SpawnError, GLib.SpawnError.NOENT)) throw MISSING;
            throw e;
        }
        cancel.connect(() => proc.force_exit());
        const [stdout] = await proc.communicate_utf8_async(null, cancel);
        if (!proc.get_successful()) throw new Error(`tesseract exited with ${proc.get_exit_status()}`);
        return stdout ?? '';
    }

    _showResult(raw) {
        const text = formatOcrText(raw, {keepLineBreaks: this._keep.checked});
        this._state = 'result';
        this._raw = raw;
        this._result = text;
        if (text) {
            this._copy(text);
        }
        this._text.text = text || 'No text found';
        this._copyBtn.visible = !!text;
        const th = this._text.get_preferred_height(CARD_W - 24)[1];
        this._scroll.height = Math.min(TEXT_MAX_H, Math.ceil(th));
        this._card.show();
        const r = this._rect, m = this._monitor;
        const h = this._card.get_preferred_height(CARD_W)[1];
        const below = r.y + r.h + CARD_GAP + h <= m.y + m.height;
        const above = r.y - CARD_GAP - h >= m.y + TOOLBAR_Y + 48;
        let x, y;
        if (below || above) {
            y = below ? r.y + r.h + CARD_GAP : r.y - CARD_GAP - h;
            x = Math.min(Math.max(m.x, r.x), m.x + m.width - CARD_W);
        } else {
            // No room outside the region: the card sits in the middle of the monitor
            x = m.x + (m.width - CARD_W) / 2;
            y = m.y + (m.height - h) / 2;
        }
        this._card.set_position(Math.round(x - m.x), Math.round(y - m.y));
    }

    _startScan() {
        const sweep = down => {
            if (this._state !== 'reading') return;
            this._scan.ease({y: down ? this._rect.h - 2 : 0, duration: SCAN_MS, mode: Clutter.AnimationMode.EASE_IN_OUT_QUAD,
                onComplete: () => sweep(!down)});
        };
        this._scan.set({visible: true, y: 0, width: this._rect.w});
        sweep(true);
    }

    _stopScan() {
        this._scan.remove_all_transitions();
        this._scan.hide();
    }
}
