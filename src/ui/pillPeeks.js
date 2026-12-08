import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {THEME_ICONS} from '../model/icons.js';
import {noticeTitle, osdLabel, peekSize, tileColor} from '../model/pillPeeks.js';
import {PILL} from '../model/pillTokens.js';
import {icon} from './icon.js';
import {RoundEffect} from './shader.js';
import {Springs} from './springs.js';
import {setPicture} from './picture.js';

const CENTER = Clutter.ActorAlign.CENTER;
const TYPES = ['osd', 'status', 'notice', 'alert', 'shot', 'copy'];
const PARK = -1000; // parked views sit above the screen: mapped, opacity 0, out of every pick
export const OSD_ICON = {volume: 'audio-volume-high-symbolic', brightness: 'display-brightness-symbolic', kbd: 'keyboard-brightness-symbolic'};
const STATUS_GLYPHS = ['wifi', 'ethernet', 'bluetooth', 'dnd', 'charging', 'battery', 'mic', 'micOff', 'keyboard', 'check', 'warning', 'leaf', 'rec', 'desktop', 'downloads', 'timer', 'allApps'];
const C = PILL.content;

const label = (cls, o = {}) => {
    const l = new St.Label({style_class: cls, y_align: CENTER, ...o});
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
};
const box = (cls, w, h, vertical = false) => new St.BoxLayout({
    style_class: `gl-peek ${cls}`, orientation: vertical ? Clutter.Orientation.VERTICAL : Clutter.Orientation.HORIZONTAL,
    width: w, height: h, reactive: false, opacity: 0, translation_y: PARK,
});
const setClass = (actor, cls, on) => {
    if (actor.has_style_class_name(cls) !== on) (on ? actor.add_style_class_name(cls) : actor.remove_style_class_name(cls));
};
/** '#rrggbb' scaled toward black (k = share of the colour kept), as CSS color-mix(in srgb, c k, #000). */
export const darken = (hex, k) => {
    const h = hex.replace('#', '');
    if (!/^[0-9a-f]{6}$/i.test(h)) return hex;
    return `#${[0, 2, 4].map(i => Math.round(parseInt(h.slice(i, i + 2), 16) * k).toString(16).padStart(2, '0')).join('')}`;
};
const setStyle = (actor, style) => { if (actor.get_style() !== style) actor.set_style(style); };

/**
 * The five peek views, built once and parked (opacity 0, translated above the screen). Showing one is a reveal:
 * its labels are updated in place, then springs move opacity, scale and translation only.
 * Only the status view changes size, and only when an event arrives.
 */
export class PeekViews {
    /**
     * @param {St.Widget} layer the surface's content layer
     * @param {number} cx centre x of the pill in layer pixels
     * @param {{onDismiss: () => void, onAct: () => void, onCue: (i: number) => void}} cb alert buttons, a screenshot's cue buttons
     */
    constructor(layer, cx, cb) {
        /** Every round button on a peek (the pill's events watch them: a pointer on one holds the peek). */
        this.buttons = [];
        this._cx = cx;
        this._cb = cb;
        this._cur = null;
        this._ev = null;
        this._v = {};
        const builders = {osd: () => this._osd(), status: () => this._status(), notice: () => this._notice(), alert: () => this._alert(), shot: () => this._shot(), copy: () => this._copy()};
        const init = {bar: 0, pop: 1};
        for (const t of TYPES) {
            const v = builders[t]();
            v.actor.set_pivot_point(0.5, 0);
            this._place(v.actor, PILL.size[t].w, PILL.size[t].h);
            layer.add_child(v.actor);
            this._v[t] = v;
            Object.assign(init, {[`${t}.o`]: 0, [`${t}.s`]: C.outScale, [`${t}.y`]: 0});
        }
        this._last = {};
        this._springs = new Springs(layer, init, v => this._apply(v));
    }

    /** A peek view is moving. */
    get animating() { return this._springs.playing; }

    /** The type being shown, or null when everything is parked. */
    get current() { return this._cur; }

    _place(actor, w, h) {
        if (actor.width !== w || actor.height !== h) actor.set_size(w, h);
        const x = Math.round(this._cx - w / 2);
        if (actor.x !== x || actor.y !== PILL.top) actor.set_position(x, PILL.top);
    }

    /** Fill the view for `ev` and play the content choreography (in place for a same-type level or status). */
    show(ev) {
        const t = ev.type, prev = this._cur, v = this._v[t], prevEv = this._ev;
        const live = prev === t;
        v.update(ev, live);
        if (t === 'status' || t === 'copy') this._place(v.actor, peekSize(ev).w, PILL.size[t].h);
        this._cur = t;
        this._ev = ev;
        // a screenshot that just got its cue buttons stays where it is
        const inPlace = live && (t === 'osd' || t === 'status' || t === 'copy' || (t === 'shot' && prevEv?.content === ev.content) ||
            (t === 'alert' && Boolean(ev.key) && prevEv?.key === ev.key));
        if (inPlace) return;
        const d = PILL.spring.peek.duration;
        if (!live) for (const o of TYPES) if (o !== t) this._leave(o);
        this._enter(t, live ? 0 : C.inAt * d);
    }

    /** Every view leaves at once (a panel takes the pill): content first. */
    hide() {
        this._cur = null;
        this._ev = null;
        this._folding = null;
        for (const t of TYPES) this._leave(t);
    }

    /**
     * The peek's time is up: its content stays on the shape and shrinks with it into the resting pill, as part of the same
     * surface, fading only over the last stretch (`follow` runs on every frame of the shape). Other views leave as usual.
     */
    fold(rest = PILL.size.idle) {
        const t = this._cur;
        this._cur = null;
        this._ev = null;
        for (const o of TYPES) if (o !== t) this._leave(o);
        if (!t || this._springs.target(`${t}.o`) === 0) return;
        const a = this._v[t].actor;
        this._folding = {t, w: a.width, h: a.height, w0: rest.w, h0: rest.h};
    }

    /** One frame of the shape (its current width and height) while a view folds with it. */
    follow(v) {
        const f = this._folding;
        if (!f) return;
        const a = this._v[f.t].actor;
        // Uniform scale that keeps the content inside the shape; it is gone just before the pill is back at rest
        const s = Math.max(0.05, Math.min(v.w / f.w, v.h / f.h));
        const p = Math.min(1, Math.max(0, (v.h - f.h0) / Math.max(1, f.h - f.h0)));
        const q = f.h > f.h0 + 1 ? p : Math.min(1, Math.max(0, (v.w - f.w0) / Math.max(1, f.w - f.w0)));
        const o = q * q * (3 - 2 * q);
        const op = Math.round(255 * Math.min(1, o * 1.6));
        a.set_scale(s, s);
        a.opacity = op;
        if (op === 0 || (Math.abs(v.w - f.w0) < 0.5 && Math.abs(v.h - f.h0) < 0.5)) {
            this._folding = null;
            this._springs.set({[`${f.t}.o`]: 0, [`${f.t}.s`]: C.outScale});
        }
    }

    _leave(t) {
        if (this._springs.target(`${t}.o`) === 0) return;
        this._springs.to({[`${t}.o`]: 0, [`${t}.s`]: C.outScale}, C.out);
    }

    _enter(t, delay) {
        if (this._folding?.t === t) this._folding = null;
        const k = n => `${t}.${n}`;
        this._springs.set({[k('o')]: 0, [k('s')]: C.inScale, [k('y')]: C.inY});
        this._springs.to({[k('o')]: 1}, {...C.fade, delay});
        this._springs.to({[k('s')]: 1, [k('y')]: 0}, {...PILL.spring.peek, delay});
    }

    _apply(v) {
        const last = this._last;
        for (const t of TYPES) {
            if (this._folding?.t === t) continue;
            const a = this._v[t].actor;
            const o = Math.min(1, Math.max(0, v[`${t}.o`]));
            const op = Math.round(o * 255), s = v[`${t}.s`], y = o <= 0.002 ? PARK : v[`${t}.y`];
            if (last[`${t}.o`] !== op) { last[`${t}.o`] = op; a.opacity = op; }
            if (last[`${t}.s`] !== s) { last[`${t}.s`] = s; a.set_scale(s, s); }
            if (last[`${t}.y`] !== y) { last[`${t}.y`] = y; a.translation_y = y; }
        }
        const osd = this._v.osd;
        const bar = Math.max(0.001, v.bar);
        if (last.bar !== bar) { last.bar = bar; osd.fill.set_scale(bar, 1); }
        if (last.pop !== v.pop) { last.pop = v.pop; osd.icon.set_scale(v.pop, v.pop); }
    }

    // ---- level OSD: icon, bar (or three segments for the keyboard light), number ----
    _osd() {
        const {w, h} = PILL.size.osd;
        const actor = box('gl-peek-row gl-bar', w, h);
        const ic = new St.Icon({icon_size: 16, style_class: 'gl-peek-icon'});
        ic.set_pivot_point(0.5, 0.5);
        actor.add_child(new St.Bin({width: 20, y_align: CENTER, child: ic}));
        const track = new St.Widget({style_class: 'gl-peek-track', width: C.osd.barW, height: 4, y_align: CENTER});
        const fill = new St.Widget({style_class: 'gl-peek-fill', width: C.osd.barW, height: 4});
        fill.set_pivot_point(0, 0.5);
        track.add_child(fill);
        const segs = new St.BoxLayout({style_class: 'gl-peek-segs', width: C.osd.barW, y_align: CENTER, visible: false});
        for (let i = 0; i < C.osd.segs; i++) segs.add_child(new St.Widget({style_class: 'gl-peek-seg', x_expand: true, height: 6}));
        const num = new St.Label({style_class: 'gl-peek-num', y_align: CENTER});
        actor.add_child(track);
        actor.add_child(segs);
        actor.add_child(num);
        const v = {actor, icon: ic, fill, num, segs};
        v.update = (ev, live) => {
            if (ev.gicon) ic.gicon = ev.gicon; else ic.icon_name = OSD_ICON[ev.kind] ?? OSD_ICON.volume;
            const seg = ev.kind === 'kbd';
            if (segs.visible !== seg) { segs.visible = seg; track.visible = !seg; }
            segs.get_children().forEach((s, i) => setClass(s, 'gl-peek-seg-on', i < ev.segs));
            num.text = osdLabel(ev);
            if (live) this._springs.to({bar: ev.v}, C.bar); else this._springs.set({bar: ev.v});
            this._springs.set({pop: C.pop.from});
            this._springs.to({pop: 1}, C.pop.spring);
        };
        return v;
    }

    // ---- status: glyph, text, optional right-hand value; as wide as its text ----
    _status() {
        const {w, h} = PILL.size.status;
        const actor = box('gl-peek-row gl-bar', w, h);
        const slot = new St.Widget({width: 20, height: 20, y_align: CENTER});
        const glyphs = new Map(STATUS_GLYPHS.map(g => {
            const a = icon(g, {size: 16, color: '#ffffff'});
            a.set_position(2, 2);
            a.visible = false;
            slot.add_child(a);
            return [g, a];
        }));
        // An app's own icon in place of the glyph ("Opening <app>")
        const appIcon = new St.Icon({icon_size: 18, visible: false});
        appIcon.set_position(1, 1);
        slot.add_child(appIcon);
        const text = label('gl-peek-t1', {x_expand: true});
        const right = label('gl-peek-num', {style: 'min-width: 0;'});
        actor.add_child(slot);
        actor.add_child(text);
        actor.add_child(right);
        let shown = null;
        const v = {actor, text, right};
        v.update = ev => {
            const g = ev.gicon ? appIcon : glyphs.get(ev.icon) ?? glyphs.get('check');
            if (shown !== g) { if (shown) shown.visible = false; g.visible = true; shown = g; }
            if (g === appIcon) { if (appIcon.gicon !== ev.gicon) appIcon.gicon = ev.gicon; } else g.setColor(ev.tint ?? '#ffffff');
            text.text = ev.text ?? '';
            right.text = ev.right ?? '';
            right.visible = Boolean(ev.right);
        };
        return v;
    }

    // ---- notification: tile (app icon or initial), "App \u00b7 Title" and time, body ----
    _tile(extraClass = '') {
        const tile = new St.Bin({style_class: `gl-peek-tile ${extraClass}`, width: 40, height: 40, y_align: CENTER, x_align: CENTER});
        const gicon = new St.Icon({icon_size: 32, visible: false, x_align: CENTER, y_align: CENTER});
        const initial = new St.Label({style_class: 'gl-peek-initial', y_align: CENTER, x_align: CENTER});
        const holder = new St.Widget({layout_manager: new Clutter.BinLayout()});
        holder.add_child(gicon);
        holder.add_child(initial);
        tile.set_child(holder);
        tile.setIcon = (gi, name, tint) => {
            const real = Boolean(gi);
            if (gicon.visible !== real) { gicon.visible = real; initial.visible = !real; }
            if (real) gicon.gicon = gi; else initial.text = (name || '?')[0].toUpperCase();
            setStyle(tile, real ? 'background-color: transparent;' : `background-color: ${tint ?? tileColor(name)};`);
        };
        return tile;
    }

    _notice() {
        const {w, h} = PILL.size.notice;
        const actor = box('gl-peek-row', w, h);
        const tile = this._tile();
        const col = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: CENTER});
        const head = new St.BoxLayout({x_expand: true});
        const title = label('gl-peek-t1', {x_expand: true});
        const when = label('gl-peek-t2');
        head.add_child(title);
        head.add_child(when);
        const body = label('gl-peek-t2');
        col.add_child(head);
        col.add_child(body);
        actor.add_child(tile);
        actor.add_child(col);
        const v = {actor, title, body, tile};
        v.update = ev => {
            tile.setIcon(ev.gicon, ev.app || ev.title, ev.tint);
            title.text = noticeTitle(ev);
            when.text = 'now';
            body.text = ev.body ?? '';
        };
        return v;
    }

    // ---- alert: red tile, title, body, Dismiss and an optional action ----
    _alert() {
        const {w, h} = PILL.size.alert;
        const actor = box('gl-peek-box', w, h, true);
        const row = new St.BoxLayout({height: 44, y_align: CENTER, style: 'spacing: 10px;'});
        const tile = new St.Bin({style_class: 'gl-peek-tile gl-peek-tile-alert', width: 40, height: 40, y_align: CENTER, x_align: CENTER});
        const glyph = icon('warning', {size: 22, color: '#ffffff', x_align: CENTER, y_align: CENTER});
        const gicon = new St.Icon({icon_size: 28, visible: false, x_align: CENTER, y_align: CENTER});
        const holder = new St.Widget({layout_manager: new Clutter.BinLayout()});
        holder.add_child(glyph);
        holder.add_child(gicon);
        tile.set_child(holder);
        const col = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: CENTER});
        const title = label('gl-peek-t1');
        const body = label('gl-peek-t2');
        col.add_child(title);
        col.add_child(body);
        row.add_child(tile);
        row.add_child(col);
        const buttons = new St.BoxLayout({x_align: Clutter.ActorAlign.END, x_expand: true, y_expand: true, y_align: CENTER, style: 'spacing: 8px;'});
        const dismiss = new St.Button({style_class: 'gl-peek-btn', label: 'Dismiss', reactive: true, can_focus: false, accessible_name: 'Dismiss'});
        const act = new St.Button({style_class: 'gl-peek-btn gl-peek-btn-pri', label: 'OK', reactive: true, can_focus: false, visible: false});
        dismiss.connect('clicked', () => this._cb.onDismiss());
        act.connect('clicked', () => this._cb.onAct());
        buttons.add_child(dismiss);
        buttons.add_child(act);
        actor.add_child(row);
        actor.add_child(buttons);
        const v = {actor, title, body, dismiss, act};
        v.update = ev => {
            const real = Boolean(ev.gicon);
            if (gicon.visible !== real) { gicon.visible = real; glyph.visible = !real; }
            if (real) gicon.gicon = ev.gicon;
            glyph.setGlyph(THEME_ICONS[ev.icon] ? ev.icon : 'warning');
            // linear-gradient(tint, tint mixed 62 % with black)
            if (ev.tint) setStyle(tile, `background-gradient-start: ${ev.tint}; background-gradient-end: ${darken(ev.tint, 0.62)};`); else setStyle(tile, '');
            title.text = ev.title ?? '';
            setStyle(title, ev.big ? 'font-size: 18pt; font-feature-settings: "tnum";' : '');
            body.text = ev.body ?? '';
            act.label = ev.act ?? '';
            act.accessible_name = ev.act ?? '';
            if (act.visible !== Boolean(ev.act)) act.visible = Boolean(ev.act);
        };
        return v;
    }

    // ---- copy: a glyph or the picture's thumbnail, "Copied" and what was, round buttons ----
    _copy() {
        const {w, h} = PILL.size.copy;
        const actor = box('gl-peek-row gl-bar', w, h);
        const slot = new St.Widget({width: 20, height: 20, y_align: CENTER, layout_manager: new Clutter.BinLayout()});
        const glyph = icon('clipboard', {size: 16, color: '#ffffff', x_align: CENTER, y_align: CENTER});
        const thumb = new St.Widget({width: 20, height: 20, visible: false});
        slot.add_child(glyph);
        slot.add_child(thumb);
        const title = label('gl-peek-t1', {style: 'margin-right: 8px;'});
        title.clutter_text.ellipsize = Pango.EllipsizeMode.NONE; // the words never shorten, only what was copied
        const body = label('gl-peek-t2', {x_expand: true, style: 'margin-right: 8px;'});
        const btnBox = new St.BoxLayout({y_align: CENTER, style: 'spacing: 6px;'});
        let labels = [], bodyText = '';
        const hint = () => {
            const i = btns.findIndex(b => b.visible && b.hover);
            body.text = i >= 0 ? labels[i] ?? '' : bodyText;
        };
        const btns = [0, 1].map(i => {
            // 20 px: as large as the 26 px pill allows
            const b = new St.Button({style_class: 'gl-peek-cue gl-peek-cue-sm', can_focus: false, reactive: true, width: 20, height: 20,
                child: icon('check', {size: 12, color: '#ffffff', x_align: CENTER, y_align: CENTER})});
            this.buttons.push(b);
            b.connect('clicked', () => this._cb.onCue?.(i));
            b.connect('notify::hover', () => hint());
            btnBox.add_child(b);
            return b;
        });
        actor.add_child(slot);
        actor.add_child(title);
        actor.add_child(body);
        actor.add_child(btnBox);
        const v = {actor, title, body};
        v.update = ev => {
            const pic = Boolean(ev.thumb);
            thumb.visible = pic;
            glyph.visible = !pic;
            if (pic && thumb._path !== ev.thumb) {
                // Decoded at the tile's size out of the Shell (ui/picture.js); a soft tile until it is there
                thumb._path = ev.thumb;
                setStyle(thumb, 'background-color: rgba(255,255,255,0.10); border-radius: 5px;');
                setPicture(thumb, GLib.filename_to_uri(ev.thumb, null), {w: 20, h: 20, radius: 5});
            }
            else { glyph.setGlyph(THEME_ICONS[ev.icon] ? ev.icon : 'clipboard'); glyph.setColor(ev.tint ?? '#ffffff'); }
            title.text = ev.title ?? 'Copied';
            bodyText = ev.body ?? '';
            const acts = (ev.actions ?? []).slice(0, btns.length);
            labels = acts.map(a => a.label);
            btns.forEach((b, i) => {
                const a = acts[i];
                b.visible = Boolean(a);
                if (a) { b.accessible_name = a.label; b.child.setGlyph(a.glyph); }
            });
            hint();
        };
        return v;
    }

    // ---- screenshot: the captured image with rounded corners, a caption ----
    _shot() {
        const {w, h} = PILL.size.shot;
        const {imgW, imgH, imgR} = C.shot;
        const actor = box('gl-peek-box', w, h, true);
        // The image covers the frame (cropped from the centre), the frame rounds its corners
        const frame = new Clutter.Actor({width: imgW, height: imgH, reactive: false, clip_to_allocation: true});
        const img = new Clutter.Actor({width: imgW, height: imgH, reactive: false, content_gravity: Clutter.ContentGravity.RESIZE_FILL});
        frame.add_child(img);
        const round = new RoundEffect();
        round.setFloat('u_size', imgW, imgH);
        round.setFloat('u_r', imgR);
        frame.add_effect(round);
        const foot = new St.BoxLayout({height: 22, style: 'margin-top: 8px; padding: 0 4px;'});
        const title = label('gl-peek-t1', {x_expand: true, style: 'font-size: 9.5pt;'});
        const where = label('gl-peek-t2');
        foot.add_child(title);
        foot.add_child(where);
        // Its cue: glass circles on the picture's lower right; the one under the pointer names itself where "Pictures" is
        const cues = new St.BoxLayout({style: 'spacing: 6px;', reactive: false, visible: false});
        const btns = Array.from({length: PILL.stack.cue.max}, (_, i) => {
            // 32 px, as the cards' round buttons
            const b = new St.Button({style_class: 'gl-peek-cue', can_focus: false, reactive: true, width: 32, height: 32,
                child: icon('check', {size: 16, x_align: CENTER, y_align: CENTER})});
            this.buttons.push(b);
            b.connect('clicked', () => this._cb.onCue?.(i));
            b.connect('notify::hover', () => hint());
            cues.add_child(b);
            return b;
        });
        const overlay = new St.Widget({layout_manager: new Clutter.BinLayout(), width: imgW, height: imgH});
        cues.set({x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.END, x_expand: true, y_expand: true, style: 'spacing: 6px; margin: 0 8px 8px 0;'});
        overlay.add_child(frame);
        overlay.add_child(cues);
        actor.add_child(overlay);
        actor.add_child(foot);
        let labels = [], whereText = '';
        const hint = () => {
            const i = btns.findIndex(b => b.visible && b.hover);
            where.text = i >= 0 ? labels[i] ?? '' : whereText;
        };
        const v = {actor, img, title};
        v.update = ev => {
            img.set_content(ev.content ?? null);
            const [, cw, ch] = ev.content ? ev.content.get_preferred_size() : [false, 0, 0];
            const k = cw > 0 && ch > 0 ? Math.max(imgW / cw, imgH / ch) : 1;
            const iw = cw > 0 ? Math.round(cw * k) : imgW, ih = ch > 0 ? Math.round(ch * k) : imgH;
            img.set_size(iw, ih);
            img.set_position(Math.round((imgW - iw) / 2), Math.round((imgH - ih) / 2));
            title.text = ev.title ?? 'Screenshot';
            whereText = ev.where ?? '';
            const acts = (ev.actions ?? []).slice(0, btns.length);
            labels = acts.map(a => a.label);
            btns.forEach((b, i) => {
                const a = acts[i];
                b.visible = Boolean(a);
                if (a) { b.accessible_name = a.label; b.child.setGlyph(a.glyph); }
            });
            cues.visible = acts.length > 0;
            hint();
        };
        return v;
    }

    destroy() {
        this._springs.destroy();
    }
}
