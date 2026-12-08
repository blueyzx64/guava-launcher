import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import {EASE} from '../model/ease.js';
import {cardLabel, cardModel, cardTargets, foldSteps, moreText, moreY, releaseVelocity, stackExtent, swipeOpacity, swipeOutcome} from '../model/pillStack.js';
import {PILL} from '../model/pillTokens.js';
import {glassBox} from './glass/glassView.js';
import {ShapeView} from './shapeView.js';
import {icon} from './icon.js';
import {OSD_ICON, darken} from './pillPeeks.js';
import {RoundEffect} from './shader.js';
import {Springs} from './springs.js';
import {clamp01} from '../model/math.js';

const S = PILL.stack;
const CENTER = Clutter.ActorAlign.CENTER;
const PARK = -2000; // parked cards sit above the screen: mapped, opacity 0, out of every pick
const POOL = S.max;
const DROP_PAD = 6; // px of slack around a cue button for a drop
const KEYS = ['y', 's', 'o', 'x', 'c', 'xo']; // per card: translation y, scale, opacity, swipe x, content opacity, x-button opacity
const nowMs = () => GLib.get_monotonic_time() / 1000;

const label = (cls, o = {}) => {
    const l = new St.Label({style_class: cls, y_align: CENTER, ...o});
    l.clutter_text.ellipsize = Pango.EllipsizeMode.END;
    return l;
};
const setText = (l, text) => { if (l.text !== text) l.text = text; };
const setVisible = (a, on) => { if (a.visible !== on) a.visible = on; };
const setStyle = (a, style) => { if (a.get_style() !== style) a.set_style(style); };
const setClass = (a, cls, on) => { if (a.has_style_class_name(cls) !== on) (on ? a.add_style_class_name(cls) : a.remove_style_class_name(cls)); };

/**
 * The event stack under the pill: a pool of six prebuilt cards (380 x 72, static style classes) that are filled in place and
 * moved with translation, scale and opacity only. PillState decides what stacks and where (collapsed: 12 px peek, 5 % smaller,
 * three shown; hover: a list); this class plays it. Hover, click and swipe are handled on the cards themselves: one hover
 * strip over the stack, a pan gesture and a button per card, no stage-wide handler. A card that leaves frees its slot when it
 * has faded out, so nothing here runs while the stack is idle.
 */
export class StackLayer {
    /**
     * @param {St.Widget} parent the surface's layer under the pill; its origin is the first card's top-left corner
     * @param {{onHover: (on:boolean) => void, onOpen: (id:number) => void, onDismiss: (id:number, dir:number) => void, onAct: (id:number) => void, onCue: (id:number, i:number) => void}} cb
     */
    constructor(parent, cb, {glass = false} = {}) {
        this._cb = cb;
        this._glass = glass;
        this._byId = new Map();
        this._ext = -1;
        this._more = '';
        // The hover strip: its size follows the stack's extent (set when the layout changes, never per frame)
        this.strip = new St.Widget({name: 'guava-pill-stack', layout_manager: new Clutter.FixedLayout(), reactive: true, track_hover: true, width: S.card.w, height: 0});
        parent.add_child(this.strip);
        this._moreLabel = new St.Label({style_class: 'gl-more', width: S.more.w, height: S.more.h, opacity: 0, translation_y: PARK, reactive: false});
        this._moreLabel.set_position(Math.round((S.card.w - S.more.w) / 2), moreY());
        this.strip.add_child(this._moreLabel);
        this._slots = Array.from({length: POOL}, (_, i) => this._build(i));
        const init = {more: 0};
        for (const s of this._slots) Object.assign(init, {[s.k.y]: S.enter.y, [s.k.s]: S.enter.scale, [s.k.o]: 0, [s.k.x]: 0, [s.k.c]: 1, [s.k.xo]: 0});
        this._last = new Map();
        this._springs = new Springs(this.strip, init, v => this._apply(v));
        // has-pointer does not reach ancestors, so the strip (gaps) and every card's controls report on their own; the answer is
        // read once the pointer has settled (one idle callback), so moving from one card to the next is not "left, entered"
        this._hovered = false;
        this._hoverIdle = 0;
        this._drop = null;
        this._dragHover = false;
        const moved = () => this._pointerMoved();
        for (const a of [this.strip, ...this._slots.flatMap(s => this._controls(s))]) a.connect('notify::has-pointer', moved);
        // The first card after login cost a 100 ms stall (filled, styled and laid out for the first time): one spare card is filled
        // and laid out once the session is idle, so the first real one is only a reveal
        this._warmId = GLib.timeout_add(GLib.PRIORITY_LOW, 3000, () => { this._warmId = 0; this._warm(); return GLib.SOURCE_REMOVE; });
    }

    _warm() {
        const slot = this._slots.at(-1);
        if (slot.id !== null) return;
        for (const ev of [{type: 'notice', title: 'Guava', body: 'Ready', app: 'Guava', t: 0},
            {type: 'cue', title: 'Text', detail: 'Ready', icon: 'paste', actions: [{label: 'Copy', glyph: 'paste'}, {label: 'Search', glyph: 'search'}], t: 0}]) {
            try { this._fill(slot, ev); } catch (e) { console.warn(`guava-launcher: warm card: ${e.message}`); return; }
            slot.card.get_preferred_width(-1);
            slot.card.get_preferred_height(-1);
        }
        slot.ev = null;
    }

    _over() {
        return this.strip.has_pointer || this._slots.some(s => s.id !== null && this._controls(s).some(a => a.has_pointer));
    }

    _controls(s) { return [s.face, s.x, s.ui.dismiss, s.ui.act, ...s.ui.cue]; }

    _pointerMoved() {
        if (this._hoverIdle) return;
        this._hoverIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._hoverIdle = 0;
            const on = this._over();
            if (on !== this._hovered) { this._hovered = on; this._cb.onHover(on); }
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Cards that are on screen or on their way out. */
    get active() { return this._slots.filter(s => s.id !== null || s.leaving).length; }

    get springs() { return this._springs; }

    /** The slot showing stack card `id`, or undefined. */
    slot(id) { return this._byId.get(id); }

    get slots() { return this._slots; }

    _build(i) {
        const {w, h} = S.card;
        const k = Object.fromEntries(KEYS.map(n => [n, `${i}.${n}`]));
        const card = new St.Widget({style_class: 'gl-card', layout_manager: new Clutter.FixedLayout(), reactive: true, track_hover: true, width: w, height: h, opacity: 0, translation_y: PARK});
        card.set_pivot_point(0.5, 1); // the cards behind peek 12 px below the front one: scale grows up from the bottom edge
        const glass = this._glass ? glassBox(w, h, 22, this._glass === 'light') : new ShapeView({width: w, height: h, radius: 22});
        card.add_child(glass);
        const face = new St.Button({reactive: true, can_focus: true, width: w, height: h, style: 'padding: 0;'});
        const inner = new St.BoxLayout({style_class: 'gl-card-row', x_expand: true, y_expand: true, width: w, height: h});
        face.set_child(inner);

        const tile = new St.Widget({style_class: 'gl-card-tile', layout_manager: new Clutter.BinLayout(), width: S.tile, height: S.tile, y_align: CENTER});
        const mid = {x_align: CENTER, y_align: CENTER};
        const initial = new St.Label({style_class: 'gl-peek-initial', ...mid});
        const gicon = new St.Icon({icon_size: 32, ...mid});
        const glyph = icon('check', {size: 16, ...mid});
        const osdIcon = new St.Icon({icon_size: 16, style_class: 'gl-peek-icon', ...mid});
        const imgBox = new St.Widget({width: S.tile, height: S.tile, clip_to_allocation: true, ...mid});
        const img = new Clutter.Actor({width: S.tile, height: S.tile, content_gravity: Clutter.ContentGravity.RESIZE_FILL});
        const round = new RoundEffect();
        round.setFloat('u_size', S.tile, S.tile);
        round.setFloat('u_r', S.tileRadius);
        imgBox.add_effect(round);
        imgBox.add_child(img);
        for (const a of [initial, gicon, glyph, osdIcon, imgBox]) { a.visible = false; tile.add_child(a); }

        const barW = w - 2 * S.pad - S.tile - 12;
        const col = new St.BoxLayout({orientation: Clutter.Orientation.VERTICAL, x_expand: true, y_align: CENTER});
        const head = new St.BoxLayout({x_expand: true});
        const cat = label('gl-card-cat', {x_expand: true});
        const when = label('gl-card-when');
        head.add_child(cat);
        head.add_child(when);
        const title = label('gl-card-title');
        const body = label('gl-card-body');
        const track = new St.Widget({style_class: 'gl-card-track', width: barW, height: 4, style: 'margin-top: 7px;', visible: false});
        const fill = new St.Widget({style_class: 'gl-card-fill', width: barW, height: 4});
        fill.set_pivot_point(0, 0.5);
        track.add_child(fill);
        const segs = new St.BoxLayout({style_class: 'gl-card-segs', width: barW, style: 'margin-top: 7px;', visible: false});
        for (let n = 0; n < PILL.content.osd.segs; n++) segs.add_child(new St.Widget({style_class: 'gl-card-seg', x_expand: true, height: 6}));
        for (const a of [head, title, body, track, segs]) col.add_child(a);

        const acts = new St.BoxLayout({style_class: 'gl-card-acts', y_align: CENTER, visible: false});
        const dismiss = new St.Button({style_class: 'gl-card-btn', label: 'Dismiss', can_focus: false, accessible_name: 'Dismiss'});
        const act = new St.Button({style_class: 'gl-card-btn gl-card-btn-pri', label: 'OK', can_focus: false, visible: false});
        acts.add_child(dismiss);
        acts.add_child(act);
        // A cue's buttons: circles with a glyph; the one under the pointer names itself on the body line
        const cue = Array.from({length: S.cue.max}, () => {
            const b = new St.Button({style_class: 'gl-card-cue', can_focus: false, width: S.cue.btn, height: S.cue.btn, visible: false,
                child: icon('check', {size: 16, x_align: CENTER, y_align: CENTER})});
            acts.add_child(b);
            return b;
        });

        inner.add_child(tile);
        inner.add_child(col);
        inner.add_child(acts);

        // 28 px target centred on the corner, a 22 px dot inside
        const x = new St.Button({style_class: 'gl-card-x', can_focus: false, accessible_name: 'Dismiss', opacity: 0, reactive: true,
            child: new St.Label({style_class: 'gl-card-x-dot', text: '\u00d7', x_align: CENTER, y_align: CENTER})});
        x.set_position(S.x.offset, S.x.offset);
        card.add_child(face);
        card.add_child(x);
        this.strip.add_child(card);

        const slot = {i, k, card, glass, face, inner, x, id: null, leaving: false, ev: null, t: null, sig: '', fresh: false, delay: 0, dir: 0, drag: null, panned: false,
            ui: {tile, initial, gicon, glyph, osdIcon, imgBox, img, cat, when, title, body, track, fill, segs, acts, dismiss, act, cue}};
        const live = () => slot.id !== null && !slot.leaving;
        face.connect('notify::pressed', () => { if (face.pressed) slot.panned = false; });
        face.connect('clicked', () => { if (live() && !slot.panned) this._cb.onOpen(slot.id); });
        x.connect('clicked', () => { if (live()) this._cb.onDismiss(slot.id, 0); });
        dismiss.connect('clicked', () => { if (live()) this._cb.onDismiss(slot.id, 0); });
        act.connect('clicked', () => { if (live()) this._cb.onAct(slot.id); });
        cue.forEach((b, i) => {
            b.connect('clicked', () => { if (live() && !slot.panned) this._cb.onCue(slot.id, i); });
            b.connect('notify::hover', () => this._cueHint(slot));
        });
        this._pan(slot, live);
        return slot;
    }

    /** Swipe sideways: a horizontal pan gesture on the card (the same on Shell 50 and 51), following the pointer 1:1. */
    _pan(slot, live) {
        const pan = new Clutter.PanGesture({pan_axis: Clutter.PanAxis.X, min_n_points: 1, max_n_points: 1, begin_threshold: S.swipe.thresholdPx});
        slot.card.add_action(pan);
        slot.pan = pan;
        pan.connect('recognize', () => {
            if (!live()) return;
            slot.panned = true;
            slot.drag = {dx: 0, samples: []};
        });
        pan.connect('pan-update', g => {
            const d = slot.drag;
            if (!d) return;
            const dx = g.get_accumulated_delta().get_x(), t = nowMs(); // a Graphene.Vec2
            d.dx = dx;
            d.samples.push({t, dx});
            while (d.samples.length > 2 && t - d.samples[0].t > S.swipe.velocityWindowMs) d.samples.shift();
            this._springs.set({[slot.k.x]: dx, [slot.k.o]: swipeOpacity(dx)});
        });
        pan.connect('end', () => this._release(slot));
        pan.connect('cancel', () => this._release(slot, true));
    }

    _release(slot, cancelled = false) {
        const d = slot.drag;
        slot.drag = null;
        if (!d) return;
        const out = cancelled || slot.id === null || slot.leaving ? {dismiss: false} : swipeOutcome(d.dx, releaseVelocity(d.samples, nowMs()));
        if (out.dismiss) {
            slot.dir = out.dir;
            this._cb.onDismiss(slot.id, out.dir);
        } else {
            this._springs.to({[slot.k.x]: 0, [slot.k.o]: slot.t?.o ?? 0}, PILL.spring.release);
        }
    }

    _fill(slot, ev) {
        const m = cardModel(ev), u = slot.ui, t = m.tile;
        slot.ev = ev;
        setText(u.cat, m.cat);
        setText(u.when, m.right);
        setText(u.title, m.title);
        setVisible(u.title, Boolean(m.title));
        setText(u.body, m.body);
        setVisible(u.body, Boolean(m.body));
        setClass(slot.card, 'gl-card-alert', m.alert);
        const accessible = cardLabel(ev);
        if (slot.face.accessible_name !== accessible) slot.face.accessible_name = accessible;

        for (const [name, a] of Object.entries({initial: u.initial, gicon: u.gicon, glyph: u.glyph, osd: u.osdIcon, image: u.imgBox})) setVisible(a, name === t.kind);
        const solid = t.kind === 'initial' || t.kind === 'glyph' || t.kind === 'osd';
        // A linear-gradient (tint, tint 62 % mixed with black) and a 1 px highlight along the top
        setStyle(u.tile, solid ? `background-gradient-direction: vertical; background-gradient-start: ${t.tint}; background-gradient-end: ${darken(t.tint, 0.62)}; box-shadow: inset 0 1px 0 rgba(255,255,255,0.25);` : '');
        if (t.kind === 'initial') setText(u.initial, t.letter);
        else if (t.kind === 'gicon') u.gicon.gicon = t.gicon;
        else if (t.kind === 'glyph') u.glyph.setGlyph(t.glyph);
        else if (t.kind === 'osd') { if (t.gicon) u.osdIcon.gicon = t.gicon; else u.osdIcon.icon_name = OSD_ICON[t.name] ?? OSD_ICON.volume; }
        else this._image(u, t.content);

        setVisible(u.track, m.bar !== null);
        if (m.bar !== null) u.fill.set_scale(Math.max(0.001, clamp01(m.bar)), 1);
        setVisible(u.segs, m.segs >= 0);
        if (m.segs >= 0) u.segs.get_children().forEach((s, i) => setClass(s, 'gl-card-seg-on', i < m.segs));
        setVisible(u.acts, Boolean(m.actions || m.cue?.length));
        setVisible(u.dismiss, Boolean(m.actions));
        setVisible(u.act, Boolean(m.actions?.act));
        if (m.actions && u.act.label !== m.actions.act) { u.act.label = m.actions.act; u.act.accessible_name = m.actions.act; }
        slot.cue = m.cue;
        slot.cueBody = m.body;
        u.cue.forEach((b, i) => {
            const a = m.cue?.[i];
            setVisible(b, Boolean(a));
            if (!a) return;
            if (b.accessible_name !== a.label) b.accessible_name = a.label;
            b.child.setGlyph(a.glyph);
        });
        if (m.cue) this._cueHint(slot);
    }

    // A drag held over the cards: dropped on a cue's button runs it.
    // The drag owns the pointer, so no hover or crossing reaches the cards: the drag's stage position is hit-tested here.

    /** The live cue button under stage (x, y), with DROP_PAD px of slack around it, or null. */
    _cueAt(x, y) {
        for (const slot of this._slots) {
            if (slot.id === null || slot.leaving || !slot.cue || slot.card.opacity === 0) continue;
            for (let i = 0; i < slot.ui.cue.length; i++) {
                const b = slot.ui.cue[i];
                if (!b.visible || !b.mapped) continue;
                const [ok, lx, ly] = b.transform_stage_point(x, y);
                if (ok && lx >= -DROP_PAD && ly >= -DROP_PAD && lx <= b.width + DROP_PAD && ly <= b.height + DROP_PAD) return {slot, i, id: slot.id};
            }
        }
        return null;
    }

    _setDrop(t) {
        const old = this._drop ?? null;
        if (old?.slot === t?.slot && old?.i === t?.i) return;
        this._drop = t;
        if (old) { old.slot.ui.cue[old.i].remove_style_pseudo_class('drop'); this._cueHint(old.slot); }
        if (t) { t.slot.ui.cue[t.i].add_style_pseudo_class('drop'); this._cueHint(t.slot); }
    }

    /** A drag moved to stage (x, y): the cue button under it lights up and names itself; the stack holds open while it is over the cards. */
    dragOver(x, y) {
        const t = this._cueAt(x, y);
        this._setDrop(t);
        const [ok, sx, sy] = this.strip.transform_stage_point(x, y);
        const on = t !== null || (this.strip.height > 0 && ok && sx >= 0 && sy >= 0 && sx <= this.strip.width && sy <= this.strip.height);
        if (on !== this._dragHover) { this._dragHover = on; this._hovered = on; this._cb.onHover(on); }
    }

    /** The drag is over: dropped (`drop`) on a cue button runs it. @returns {boolean} an action ran */
    dragEnd(drop) {
        const t = this._drop;
        this._setDrop(null);
        const ran = Boolean(drop && t && t.slot.id === t.id && !t.slot.leaving);
        if (ran) this._cb.onCue(t.id, t.i);
        if (this._dragHover) { this._dragHover = false; this._hovered = false; this._cb.onHover(false); }
        this._pointerMoved(); // the real pointer may rest on a card now
        return ran;
    }

    /** A cue card's body line names the button under the pointer (empty otherwise). */
    _cueHint(slot) {
        if (!slot.cue) return;
        const i = this._drop?.slot === slot ? this._drop.i : slot.ui.cue.findIndex(b => b.visible && b.hover);
        const hint = i >= 0 ? slot.cue[i]?.label ?? '' : slot.cueBody ?? '';
        setText(slot.ui.body, hint);
        setVisible(slot.ui.body, true); // the line keeps its place, so the title never moves as the pointer crosses the buttons
    }

    /** The screenshot's own image as the tile, scaled to cover it (cropped from the centre). */
    _image(u, content) {
        u.img.set_content(content);
        const [, w, h] = content ? content.get_preferred_size() : [false, 0, 0];
        const k = w > 0 && h > 0 ? Math.max(S.tile / w, S.tile / h) : 1;
        const iw = w > 0 ? w * k : S.tile, ih = h > 0 ? h * k : S.tile;
        u.img.set_size(iw, ih);
        u.img.set_position((S.tile - iw) / 2, (S.tile - ih) / 2);
    }

    /**
     * @param {object[]} fx effects of one PillState call
     * @param {object} snap PillState.snapshot() after them
     */
    sync(fx, snap) {
        const cards = new Map(snap.stack.map(c => [c.id, c]));
        let batch = 0;
        for (const f of fx) {
            if (f.type === 'stackIn') { if (cards.has(f.id)) this._enter(cards.get(f.id), batch++); }
            else if (f.type === 'stackUpdate') { const s = this._byId.get(f.id); if (s && cards.has(f.id)) this._fill(s, cards.get(f.id).ev); }
            else if (f.type === 'stackOut') this._leave(f.id, f.why);
            else if (f.type === 'fold') this._fold(f.ids);
        }
        this._layout(snap);
        this._hovered = snap.hovered;
        if (!snap.hovered && snap.stack.length && this._over()) this._pointerMoved(); // the machine let go of hover (a fold) while the pointer still rests on a card
    }

    _alloc() {
        let s = this._slots.find(x => x.id === null && !x.leaving);
        if (s) return s;
        s = this._slots.find(x => x.leaving); // the pool is six: the oldest card on its way out makes room
        if (s) { this._springs.set({[s.k.o]: 0}); this._free(s); }
        return s ?? null;
    }

    _free(slot) {
        slot.id = null;
        slot.leaving = false;
        slot.ev = null;
        slot.t = null;
        slot.dir = 0;
        slot.drag = null;
    }

    _enter(c, k) {
        const s = this._alloc();
        if (!s) return;
        s.id = c.id;
        s.leaving = false;
        s.t = null;
        s.dir = 0;
        s.fresh = true;
        s.delay = k * S.enter.staggerS;
        this._byId.set(c.id, s);
        this._fill(s, c.ev);
        const o = s.k;
        this._springs.set({[o.y]: S.enter.y, [o.s]: S.enter.scale, [o.o]: 0, [o.x]: 0, [o.c]: 1, [o.xo]: 0});
        this.strip.set_child_above_sibling(s.card, null); // the newest card is on top
    }

    /** A card goes back up under the pill (or sideways after a swipe) and frees its slot once it has faded. */
    _leave(id, why) {
        const s = this._byId.get(id);
        if (!s) return;
        this._byId.delete(id);
        s.id = null;
        s.leaving = true;
        s.t = null;
        const k = s.k;
        if (why === 'dismiss' && s.dir) {
            this._springs.to({[k.x]: s.dir * S.swipe.flingPx}, S.leave.spring);
        } else {
            this._springs.to({[k.y]: this._springs.values[k.y] + S.leave.y, [k.s]: S.leave.scale}, S.leave.spring);
        }
        this._springs.to({[k.o]: 0}, {duration: S.leave.fadeS});
    }

    /** The cards behind fold into the front one (160 ms), then all of them tuck up under the pill (240 ms ease-in). */
    _fold(ids) {
        const front = this._byId.get(ids[0]);
        const frontY = front ? this._springs.target(front.k.y) : 0;
        ids.forEach((id, i) => {
            const s = this._byId.get(id);
            if (!s) return;
            this._byId.delete(id);
            s.id = null;
            s.leaving = true;
            s.t = null;
            const k = s.k, st = foldSteps(i, frontY);
            const fold = {duration: S.foldMs / 1000, curve: EASE.standard};
            this._springs.tween({[k.y]: st.fold.y, [k.s]: st.fold.scale}, fold);
            if (i) this._springs.tween({[k.o]: 0}, {...fold, duration: S.fold.behindFadeS});
            this._springs.to({[k.c]: st.fold.c}, {duration: S.fold.contentFadeS});
            const tuck = {duration: S.tuckMs / 1000, curve: EASE.in, delay: S.fold.tuckAtS, chain: true};
            this._springs.tween({[k.y]: st.tuck.y, [k.s]: st.tuck.scale}, tuck);
            this._springs.tween({[k.o]: 0}, {...tuck, duration: S.tuck.fadeS});
        });
    }

    _layout(snap) {
        const targets = cardTargets(snap.stack, snap.hovered);
        for (const t of targets) {
            const s = this._byId.get(t.id);
            if (!s) continue;
            const k = s.k, was = s.t ?? {}, delay = s.fresh ? s.delay : 0;
            s.fresh = false;
            if (was.y !== t.y || was.scale !== t.scale) this._springs.to({[k.y]: t.y, [k.s]: t.scale}, {...PILL.spring.morph, delay});
            if (was.o !== t.o && !s.drag) this._springs.to({[k.o]: t.o}, {duration: t.o ? S.enter.fadeS : S.leave.fadeS, delay});
            if (was.c !== t.c) this._springs.to({[k.c]: t.c}, {duration: S.fold.contentFadeS});
            if (was.xo !== t.xo) {
                this._springs.to({[k.xo]: t.xo}, {duration: S.leave.fadeS});
                // It pops from 0.6 (200 ms, overshoot)
                s.x.set_pivot_point(0.5, 0.5);
                s.x.ease({scale_x: t.xo ? 1 : 0.6, scale_y: t.xo ? 1 : 0.6, duration: 200, mode: Clutter.AnimationMode.EASE_OUT_BACK});
            }
            s.t = t;
        }
        const ext = stackExtent(snap.stack.length, snap.hovered);
        if (ext !== this._ext) { this._ext = ext; this.strip.set_height(ext); }
        const more = moreText(snap.more);
        if (more !== this._more) {
            this._more = more;
            if (more) this._moreLabel.text = more;
            this._springs.to({more: more ? 1 : 0}, {duration: S.enter.fadeS});
        }
    }

    // Per frame: translation, scale and opacity only

    _apply(v) {
        const last = this._last;
        const put = (a, key, value, fn) => { if (last.get(key) !== value) { last.set(key, value); fn(a, value); } };
        for (const s of this._slots) {
            const k = s.k, o = clamp01(v[k.o]), parked = o <= 0.002;
            put(s.card, `${k.o}`, Math.round(o * 255), (a, n) => { a.opacity = n; });
            put(s.card, k.y, parked ? PARK : v[k.y], (a, n) => { a.translation_y = n; });
            put(s.card, k.s, v[k.s], (a, n) => a.set_scale(n, n));
            put(s.card, k.x, v[k.x], (a, n) => { a.translation_x = n; });
            put(s.inner, k.c, Math.round(clamp01(v[k.c]) * 255), (a, n) => { a.opacity = n; });
            put(s.x, k.xo, Math.round(clamp01(v[k.xo]) * 255), (a, n) => { a.opacity = n; });
            if (s.leaving && parked) this._free(s);
        }
        const m = clamp01(v.more);
        put(this._moreLabel, 'more.o', Math.round(m * 255), (a, n) => { a.opacity = n; });
        put(this._moreLabel, 'more.y', m <= 0.002 ? PARK : 0, (a, n) => { a.translation_y = n; });
    }

    destroy() {
        if (this._warmId) GLib.Source.remove(this._warmId);
        this._warmId = 0;
        if (this._hoverIdle) GLib.Source.remove(this._hoverIdle);
        this._hoverIdle = 0;
        this._springs.destroy();
        this.strip.destroy();
    }
}
