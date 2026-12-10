import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {bubbleFrame, bubbleTargets, cardSize, morphFrame, moreText, orbAction, orbLook, orbMelt, orbSlots} from '../model/pillBubbles.js';
import {PILL} from '../model/pillTokens.js';
import {artStyle, artUri} from './coverArt.js';
import {picture, setPicture} from './picture.js';
import {icon} from './icon.js';
import {PillCard} from './pillCard.js';

const PARK = -2000;
const SIZE = PILL.orb.size;
const B = PILL.bubble;
const round1 = x => Math.round(x * 10) / 10;

/** The activity bubbles and Caps Lock circle: the shader draws the shapes, this layer moves their glyphs by transform only. */
export class Bubbles {
    constructor(surface, {services, onCard}) {
        this._s = surface;
        this._services = services;
        this._act = services.activities;
        this._onCard = onCard;
        this._slots = orbSlots();
        this._show = false;
        this._capsOn = false;
        this._state = 'closed'; // closed | open | closing
        this._morph = null; // {side, kind, gw0, size}: set while a card is open
        this._card = new PillCard(surface, {services, onClose: () => this.closeCard(),
            onBack: () => this.closeCard()});
        this._orbs = {r: this._makeOrb('r'), l: this._makeOrb('l')};
        this._caps = this._makeCaps();
        this._deskOn = false;
        this._desk = this._makeDesk();
        this.compact = false;
        this._compact = this._makeCompact();
        // +N is its own actor on the content layer, placed by translation with the orb
        this._badgeLabel = new St.Label({style_class: 'gl-orb-badge-text', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this._badge = new St.Bin({style_class: 'gl-orb-badge', reactive: false, opacity: 0, translation_y: PARK, child: this._badgeLabel});
        this._badge._last = {};
        this._badge.set_pivot_point(1, 0);
        this._badgeW = 0;
        surface.content.add_child(this._badge);
        surface.addLayer(this);
        surface.springs.onIdle = () => { if (this._state === 'closing') this._finish(); };
        this.sync();
    }

    get cardOpen() { return this._state === 'open'; }

    get card() { return this._card; }

    _makeOrb(side) {
        const o = new St.Button({style_class: 'gl-orb', reactive: true, can_focus: true, width: SIZE, height: SIZE, opacity: 0, translation_y: PARK});
        o.set_pivot_point(0.5, 0.5);
        const body = new St.Widget({layout_manager: new Clutter.BinLayout(), x_expand: true, y_expand: true});
        o._glyph = icon('timer', {size: B.glyph, color: '#ffffff', fill: true});
        o._time = new St.Label({style_class: 'gl-orb-time', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER, visible: false});
        // A download's total size is unknown, so the ring shows a quarter that turns a step each time the file grows
        o._ring = new St.DrawingArea({width: 22, height: 22, visible: false, x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        o._ring.set_pivot_point(0.5, 0.5);
        o._ring.connect('repaint', a => {
            const cr = a.get_context();
            const [w, h] = a.get_surface_size();
            const r = Math.min(w, h) / 2;
            if (a._left !== null && a._left !== undefined) {
                cr.setLineWidth(2);
                cr.setSourceRGBA(0xff / 255, 0x45 / 255, 0x3a / 255, 1);
                cr.arc(w / 2, h / 2, r - 1, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * a._left);
                cr.stroke();
                cr.$dispose();
                return;
            }
            cr.setSourceRGBA(1, 1, 1, 0.15);
            cr.arc(w / 2, h / 2, r, 0, 2 * Math.PI);
            cr.fill();
            cr.setSourceRGBA(0x5a / 255, 0xb0 / 255, 1, 1);
            cr.moveTo(w / 2, h / 2);
            cr.arc(w / 2, h / 2, r, -Math.PI / 2, -Math.PI / 2 + 2 * Math.PI * 0.25);
            cr.closePath();
            cr.fill();
            cr.$dispose();
        });
        o._dot = new St.Widget({width: 10, height: 10, visible: false, style: 'border-radius: 5px; background-color: #ff453a;',
            x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        o._blink = 0;
        body.add_child(o._ring);
        body.add_child(o._dot);
        body.add_child(o._glyph);
        body.add_child(o._time);
        o.set_child(body);
        o._side = side;
        o._look = '';
        o._last = {};
        o._clickId = o.connect('clicked', () => this.openCard(side));
        o._pressId = o.connect('notify::pressed', () => this._s.springs.to({[side === 'r' ? 'p1' : 'p2']: o.pressed ? 1 : 0}, o.pressed ? PILL.spring.press : PILL.spring.snap));
        this._s.content.add_child(o);
        return o;
    }

    _makeCaps() {
        const c = new St.Widget({name: 'guava-pill-caps', width: SIZE, height: SIZE, reactive: false, opacity: 0, translation_y: PARK, layout_manager: new Clutter.BinLayout()});
        c.set_pivot_point(0.5, 0.5);
        c._white = icon('caps', {size: PILL.caps.glyph, color: '#ffffff', fill: true});
        c._green = icon('caps', {size: PILL.caps.glyph, color: '#30d158', fill: true});
        c.add_child(c._white);
        c.add_child(c._green);
        c._last = {};
        this._s.content.add_child(c);
        return c;
    }

    _makeDesk() {
        const c = new St.Button({name: 'guava-pill-desktop', style_class: 'gl-orb', reactive: true, can_focus: true, width: SIZE, height: SIZE,
            opacity: 0, translation_y: PARK, accessible_name: 'Hidden windows'});
        c.set_pivot_point(0.5, 0.5);
        c.set_child(icon('desktop', {size: B.glyph, color: '#ffffff', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER}));
        c._last = {};
        c._clickId = c.connect('clicked', () => this.openCard('d'));
        this._s.content.add_child(c);
        return c;
    }

    sync() {
        this._syncCompact();
        const slots = orbSlots(this._act.orbs(null, ['media']));
        const desk = this._act.has('desktop');
        const grew = (slots.r && !this._slots.r) || (slots.l && !this._slots.l) || (desk && !this._deskOn);
        this._deskOn = desk;
        this._slots = {...slots, d: desk ? 'desktop' : null};
        this._dress(this._orbs.r, slots.r, slots.more);
        this._dress(this._orbs.l, slots.l, 0);
        this._layout(grew ? 'detach' : 'close');
        if (this._state === 'open') this._refreshCard();
        if (!this._s.animating) this._s.refresh(); // the +N badge is placed per frame: draw once when no spring runs
    }

    syncState(snap) {
        const show = snap.bubbles;
        const caps = snap.caps.visible;
        const glyphOn = snap.caps.glyph === 'on';
        let layout = null;
        if (show !== this._show) { this._show = show; layout = show ? 'detach' : 'peek'; }
        if (caps !== this._capsOn) {
            this._capsOn = caps;
            layout = caps ? 'detach' : 'close';
            this._s.springs.to({cap: caps ? PILL.caps.size : 0}, PILL.spring[caps ? 'detach' : 'close']);
        }
        if (this._glyphOn !== glyphOn) {
            this._glyphOn = glyphOn;
            this._s.springs.to({cg: glyphOn ? 1 : 0}, {duration: PILL.caps.fadeMs / 1000, bounce: 0});
        }
        // Always laid out again: the pill's width changes under them; the dedupe keeps the springs asleep
        this._layout(layout ?? 'close');
    }

    _dress(orb, kind, more) {
        const data = kind ? this._act.data(kind) : null;
        const got = kind === 'downloads' ? (data?.downloads ?? []).reduce((n, d) => n + (d.size ?? 0), 0) : '';
        const key = kind ? `${kind}|${more}|${kind === 'timer' || kind === 'power' ? data?.remaining : ''}|${got}` : '';
        if (orb._look === key) return;
        orb._look = key;
        orb._kind = kind;
        this._face(orb, kind, got);
        if (!kind) { if (orb === this._orbs.r) this._setBadge(''); return; }
        const look = orbLook(kind, this._act.data(kind));
        const text = moreText(more);
        const glyphOn = look.glyph !== null && kind !== 'downloads' && kind !== 'rec';
        if (glyphOn) { orb._glyph.setGlyph(look.glyph); orb._glyph.setColor(look.color === '#f4f6f8' ? '#ffffff' : look.color); }
        if (orb._glyph.visible !== glyphOn) orb._glyph.visible = glyphOn;
        if (orb._time.visible !== !glyphOn) orb._time.visible = !glyphOn;
        if (!glyphOn && orb._time.text !== look.text) orb._time.text = look.text;
        orb._time.set_style(glyphOn ? '' : `color: ${look.color};`);
        if (orb === this._orbs.r) this._setBadge(text);
        orb.accessible_name = more ? `${look.label}, and ${more} more` : look.label;
    }

    _face(orb, kind, got) {
        const ring = kind === 'downloads' || kind === 'power', dot = kind === 'rec';
        // The countdown's ring drains around its time
        const data = kind === 'power' ? this._act.data(kind) : null;
        orb._ring._left = data ? data.remaining / Math.max(1, data.total) : null;
        const size = data ? SIZE : 22;
        if (orb._ring.width !== size) orb._ring.set_size(size, size);
        if (ring) orb._ring.queue_repaint();
        if (orb._ring.visible !== ring) {
            orb._ring.visible = ring;
            orb._ring.remove_all_transitions();
            orb._ring.rotation_angle_z = 0;
            orb._got = got;
        } else if (kind === 'downloads' && got !== orb._got) {
            orb._got = got;
            orb._turn = (orb._turn ?? 0) + 90;
            orb._ring.ease({rotation_angle_z: orb._turn, duration: 400, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        }
        if (orb._dot.visible !== dot) {
            orb._dot.visible = dot;
            orb._dot.opacity = 255;
            if (orb._blink) { GLib.Source.remove(orb._blink); orb._blink = 0; }
            if (dot) {
                orb._blink = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => {
                    orb._dot.opacity = orb._dot.opacity ? 0 : 255;
                    return GLib.SOURCE_CONTINUE;
                });
            }
        }
    }

    _makeCompact() {
        const art = new St.Bin({width: 20, height: 20, reactive: false, opacity: 0, translation_y: PARK, style: artStyle(null, 6)});
        const eq = new St.BoxLayout({reactive: false, opacity: 0, translation_y: PARK, height: 14, style: 'spacing: 2px;'});
        eq._bars = [0, 1, 2].map(() => {
            const b = new St.Widget({width: 3, height: 14, style: 'border-radius: 2px; background-color: #ff8a7a;', scale_y: 0.35});
            b.set_pivot_point(0.5, 0.5);
            eq.add_child(b);
            return b;
        });
        this._s.content.add_child(art);
        this._s.content.add_child(eq);
        art._last = {};
        eq._last = {};
        return {art, eq, url: undefined, playing: false};
    }

    _syncCompact() {
        const data = this._act.data('media');
        const on = Boolean(data);
        const c = this._compact;
        if (on !== this.compact) {
            this.compact = on;
            this._s.rest = on ? PILL.size.compact : PILL.size.idle;
            if (this._show && this._state === 'closed' && !Main.overview.visible) this._s.setShape({...this._s.rest, top: PILL.top}, 'peek');
        }
        const url = data?.art || null;
        if (url !== c.url) {
            c.url = url;
            c.art.set_style(artStyle(null, 6));
            setPicture(c.art, null, {w: 20, h: 20});
            if (url) artUri(url, uri => { if (uri) picture(uri, {w: 56, h: 56, radius: 14}); if (c.url === url && uri) setPicture(c.art, uri, {w: 20, h: 20, radius: 6}); });
        }
        const playing = on && data.playing !== false;
        if (playing !== c.playing) {
            c.playing = playing;
            c.eq._bars.forEach((b, i) => {
                b.remove_all_transitions();
                b.scale_y = 0.35;
                if (!playing) return;
                const t = new Clutter.PropertyTransition({property_name: 'scale-y', duration: 450, repeat_count: -1, auto_reverse: true,
                    progress_mode: Clutter.AnimationMode.EASE_IN_OUT_SINE});
                t.set_from(0.35);
                t.set_to(1);
                b.add_transition('eq', t);
                t.advance(((3 - i) * 300) % 900 % 450);
            });
        }
    }

    _setBadge(text) {
        const was = this._badgeOn;
        this._badgeOn = text !== '';
        if (this._badgeOn && !was) {
            this._badge.remove_transition('pop');
            this._badge.set_scale(0, 0);
            this._badge.ease({scale_x: 1, scale_y: 1, duration: 300, mode: Clutter.AnimationMode.EASE_OUT_BACK});
        }
        if (!this._badgeOn || this._badgeLabel.text === text) return;
        this._badgeLabel.text = text;
        this._badgeW = this._badge.get_preferred_width(-1)[1];
    }

    _layout(token) {
        const sp = this._s.springs;
        const t = bubbleTargets({w: this._s.target.w, show: this._show, hasR: Boolean(this._slots.r), hasL: Boolean(this._slots.l), caps: this._capsOn,
            desk: this._deskOn});
        // A once-a-second tick must not wake the frame clock for springs already at rest
        const key = [t.b1x, t.b1s, t.b2x, t.b2s, t.dsk].join();
        if (key === this._targetKey) return;
        this._targetKey = key;
        const spec = (sizeKey, size) => PILL.spring[sp.target(sizeKey) === 0 && size > 0 ? 'detach' : token];
        sp.to({b1x: t.b1x, b1s: t.b1s}, spec('b1s', t.b1s));
        sp.to({b2x: t.b2x, b2s: t.b2s}, spec('b2s', t.b2s));
        sp.to({dsk: t.dsk}, PILL.spring[t.dsk > 0 ? 'detach' : 'close']);
    }

    get compactArt() { return this.compact && this._compact.art.opacity > 0 ? this._compact.art : null; }

    openCard(side) {
        const kind = this._slots[side];
        if (!kind || !this._show || this._state !== 'closed') return;
        if (kind === 'power') { this._services.battery.reopen(); return; }
        if (Main.overview.visible && orbAction(kind) !== 'stop') { Main.overview.hide(); return; }
        if (orbAction(kind) === 'stop') { this._services.tools[kind]?.stop(); return; }
        const sp = this._s.springs, v = sp.values;
        const bx = side === 'r' ? v.b1x : side === 'l' ? v.b2x : this._deskDx ?? 0, bs = side === 'r' ? v.b1s : side === 'l' ? v.b2s : v.dsk;
        const dl = this._services.downloads;
        const size = cardSize(kind, {notice: Boolean(dl?.notice), downloads: this._act.data('downloads')?.downloads?.length ?? 0});
        this._card.show(kind, size);
        this._state = 'open';
        this._morph = {side, kind, gw0: v.w};
        const d = Math.max(PILL.morph.minSize, bs);
        this._targetKey = null;
        sp.set({gw: v.w, gh: v.h, dx: bx, w: d, h: d, r: d / 2, cc: 1, ...(side === 'd' ? {dsk: 0} : {[side === 'r' ? 'b1s' : 'b2s']: 0, [side === 'r' ? 'b1x' : 'b2x']: 0})});
        this._s.setHitEnabled(false);
        this._onCard(true);
        this._s.setShape({w: size.w, h: size.h, r: size.r, top: PILL.top}, 'open');
        sp.to({dx: 0}, PILL.spring.open);
        sp.to({gw: 0, gh: 0}, PILL.morph.ghost);
        this._card.grab();
    }

    closeCard() {
        if (this._state !== 'open') return;
        this._state = 'closing';
        const sp = this._s.springs;
        this._card.release();
        sp.to({cc: 0}, {duration: PILL.morph.contentOutS, bounce: 0});
        this._s.setShape({...this._s.rest, top: PILL.top}, 'close');
        sp.to({dx: 0}, PILL.spring.close);
        this._s.setHitEnabled(true);
        this._onCard(false);
        if (!this._s.animating) this._finish();
    }

    _finish() {
        if (this._state !== 'closing') return;
        this._state = 'closed';
        this._morph = null;
        this._card.hide();
    }

    _refreshCard() {
        const m = this._morph;
        if (!m) return;
        if (this._card.update(this._act.data(m.kind))) return;
        const dl = this._services.downloads;
        const size = cardSize(m.kind, {notice: Boolean(dl?.notice), downloads: this._act.data('downloads')?.downloads?.length ?? 0});
        this._card.show(m.kind, size);
        this._s.setShape({w: size.w, h: size.h, r: size.r, top: PILL.top}, 'morph');
        this._card.grab();
    }

    apply(v, k) {
        const s = this._s, fx = s;
        const pill = {w: v.w * k, h: v.h, top: v.top};
        const f = bubbleFrame(v, pill, s.cx);
        fx.setOrbs(f.orbL, f.orbR);
        fx.setCaps(f.caps);
        fx.setDesk(f.desk);
        this._deskDx = f.glyphDesk.x - s.cx;
        const m = this._morph;
        let melt = null;
        if (m && this._card.size) {
            const mf = morphFrame(v, this._card.size, m.gw0, s.cx, v.top + v.h / 2);
            fx.setGhost(mf.ghost);
            this._card.apply(v, mf);
            if (this._state === 'open') melt = {side: m.side, g: {x: s.cx + v.dx, y: v.top + SIZE / 2, s: 1, o: orbMelt(v.w)}};
        } else {
            fx.setGhost(null);
        }
        const gr = melt?.side === 'r' ? melt.g : f.glyphR;
        this._place(this._orbs.r, gr, 1 - (1 - B.press) * v.p1);
        this._placeBadge(gr);
        this._place(this._orbs.l, melt?.side === 'l' ? melt.g : f.glyphL, 1 - (1 - B.press) * v.p2);
        this._place(this._desk, melt?.side === 'd' ? melt.g : f.glyphDesk, 1);
        const c = this._caps, g = f.glyphCaps;
        this._place(c, g, 1);
        const white = Math.round(255 * (1 - v.cg)), green = Math.round(255 * v.cg);
        if (c._last.w !== white) { c._last.w = white; c._white.opacity = white; }
        if (c._last.g !== green) { c._last.g = green; c._green.opacity = green; }
        this._placeCompact(v, pill.w, m && this._card.size ? morphFrame(v, this._card.size, m.gw0, s.cx, v.top + v.h / 2).ghost : null);
    }

    _placeCompact(v, w, ghost = null) {
        const c = this._compact, C = PILL.size.compact;
        const opening = this._morph && this._state === 'open';
        let near, x0, x1, cy;
        if (opening) {
            const m = this._morph, f = ghost && m.gw0 > 0 ? Math.min(1, ghost.hw * 2 / m.gw0) : 0;
            near = this.compact ? Math.max(0, (f - 0.5) / 0.5) : 0; // gone by the time the pill is half swallowed
            x0 = (ghost?.x ?? 0) - (ghost?.hw ?? 0); x1 = (ghost?.x ?? 0) + (ghost?.hw ?? 0); cy = ghost?.y ?? 0;
        } else {
            near = this.compact ? Math.max(0, 1 - Math.abs(v.w - C.w) / 24) * (1 - Math.min(1, Math.max(0, (v.h - C.h) / 6))) : 0;
            x0 = this._s.cx + v.dx - w / 2; x1 = this._s.cx + v.dx + w / 2; cy = v.top + v.h / 2;
        }
        const op = Math.round(255 * near * near);
        const set = (a, x, y) => {
            const tx = round1(x), ty = op ? round1(y) : PARK;
            if (a._last.op !== op) { a._last.op = op; a.opacity = op; }
            if (a._last.tx !== tx) { a._last.tx = tx; a.translation_x = tx; }
            if (a._last.ty !== ty) { a._last.ty = ty; a.translation_y = ty; }
        };
        // padding 0 8 0 6, art 20 px, three 3 px bars 2 px apart (13 px)
        set(c.art, x0 + 6, cy - 10);
        set(c.eq, x1 - 8 - 13, cy - 7);
    }

    _placeBadge(g) {
        const b = this._badge, last = b._last, out = B.badge.outset;
        const on = this._badgeOn && g.o > 0.002 && g.s > 0.02;
        const op = on ? Math.round(255 * g.o) : 0;
        const tx = on ? round1(g.x + (SIZE / 2 + out) * g.s - this._badgeW) : 0, ty = on ? round1(g.y - (SIZE / 2 + out) * g.s) : PARK;
        if (last.op !== op) { last.op = op; b.opacity = op; }
        if (last.tx !== tx) { last.tx = tx; b.translation_x = tx; }
        if (last.ty !== ty) { last.ty = ty; b.translation_y = ty; }
    }

    _place(a, g, press) {
        const last = a._last;
        const on = g.o > 0.002 && g.s > 0.02;
        const op = on ? Math.round(255 * g.o) : 0, sc = Math.round(g.s * press * 1000) / 1000;
        const tx = round1(g.x - SIZE / 2), ty = on ? round1(g.y - SIZE / 2) : PARK;
        if (last.op !== op) { last.op = op; a.opacity = op; }
        if (last.sc !== sc) { last.sc = sc; a.set_scale(sc, sc); }
        if (last.tx !== tx) { last.tx = tx; a.translation_x = tx; }
        if (last.ty !== ty) { last.ty = ty; a.translation_y = ty; }
    }

    destroy() {
        this._s.removeLayer(this);
        this._card.destroy();
        this._compact.art.destroy();
        this._compact.eq._bars.forEach(b => b.remove_all_transitions());
        this._compact.eq.destroy();
        this._s.rest = PILL.size.idle;
        for (const o of Object.values(this._orbs)) { if (o._blink) GLib.Source.remove(o._blink); o._blink = 0; o.disconnect(o._clickId); o.disconnect(o._pressId); o.destroy(); }
        this._caps.destroy();
        this._desk.disconnect(this._desk._clickId);
        this._desk.destroy();
        this._badge.destroy();
    }
}
