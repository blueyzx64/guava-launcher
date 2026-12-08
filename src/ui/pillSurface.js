import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {badgeText} from '../model/pillStack.js';
import {PILL} from '../model/pillTokens.js';
import {GlassView} from './glass/glassView.js';
import {flexOn} from './glass/motion.js';
import {PILL_SHAPE} from './islandShape.js';
import {ShapeView} from './shapeView.js';
import {Springs} from './springs.js';
import {smooth} from '../model/math.js';

/** A modal grab focuses the frame and St restyles everything inside on `:focus`; nothing styles the frame by focus, so it never takes it. */
const Frame = GObject.registerClass(class GuavaPillFrame extends St.Widget {
    // A holder only: it never picks itself, so a drag's target under it is the window below, not the island's empty frame
    vfunc_pick(ctx) {
        // Left out while something else holds the pointer (a drag picks every actor, reactive or not): no drop target.
        // Not under the overview's grab: its circles there take clicks
        const g = global.stage.get_grab_actor();
        if (g && g !== this && !this.contains(g) && !Main.overview.visible) return;
        // A window or app dragged in the overview looks for its drop target under the island too: never us
        if (this.dragging) return;
        for (let c = this.get_first_child(); c; c = c.get_next_sibling()) c.pick(ctx);
    }

    vfunc_key_focus_in() {}
    vfunc_key_focus_out() {}
});

const PARK = -2000; // the badge when hidden: above the screen, out of every pick
const BADGE = PILL.stack.badge;
const VALUES = {
    w: PILL.size.idle.w, h: PILL.size.idle.h, r: PILL.size.idle.r, top: PILL.top, hov: 0, prs: 0, vis: 1, bd: 0, ol: 0, tk: 0,
    dx: 0, // the shape's centre, as an offset from the pill's rest centre (a bubble's shape travels to the middle)
    nx: 0, // the alert's sideways nudge: the whole pill, shape and content
    b1x: 0, b1s: 0, b2x: 0, b2s: 0, cap: 0, cg: 0, dsk: 0, // right and left orb (x offset, size), Caps circle size, Caps glyph green mix, desktop circle size
    gw: 0, gh: 0, cc: 1, // the ghost pill shrinking into a card, the card's content fading out on close
    p1: 0, p2: 0, // press on the right and left orb
};
const setText = (l, text) => { if (l.text !== text) l.text = text; };
const OFF = [0, 0, 0, 0];

/**
 * The pill: one fixed-size actor at the top centre of a monitor, never resized. A shader effect on its shape layer
 * draws everything; springs drive the uniforms. Per frame only uniforms change. The hit area is the one reactive
 * actor and is repositioned only when the target shape changes. Layers (bubbles, the bubble card) register with
 * `addLayer` and get `apply(values, hoverScale)` after the shape each frame; `frame` is the monitor-sized,
 * non-reactive chrome actor that holds a click-away scrim and the root, so one modal grab covers both.
 */
export class PillSurface {
    /** @param {{monitor?: {x:number, y:number, width:number, height:number}, glass?: 'dark'|'light'|null, onGlassBar?: boolean}} o monitor defaults to the primary one */
    constructor(o = {}) {
        const {w: W, h: H, shapeH: SH} = PILL.surface;
        this.W = W;
        this.H = H;
        this.cx = W / 2;
        const m = o.monitor ?? Main.layoutManager.primaryMonitor;
        this.frame = new Frame({name: 'guava-pill-frame', layout_manager: new Clutter.FixedLayout(), reactive: false, width: m.width, height: m.height});
        this.frame.set_position(m.x, m.y);
        // Click-away for an open card, reactive only while a card is open. It stays mapped (it paints nothing and is out of every
        // pick while not reactive): showing any actor in the frame relays out the whole frame, ~80 ms on the first card opening
        this.scrim = new St.Button({name: 'guava-pill-scrim', reactive: false, visible: true, can_focus: false, width: m.width, height: m.height});
        this.root = new St.Widget({name: 'guava-pill-surface', layout_manager: new Clutter.FixedLayout(), reactive: false, width: W, height: H});
        this.root.set_position(Math.round((m.width - W) / 2), 0);
        this._layers = [];
        this._hitOn = true;
        this._shown = true;
        // Under the shape: the event stack's cards come out from under the pill and tuck back in. Its origin is the first card's
        // top-left corner; _apply keeps it 8 px below the pill's current bottom edge
        this.under = new St.Widget({name: 'guava-pill-under', layout_manager: new Clutter.FixedLayout(), reactive: false, width: PILL.stack.card.w, height: 1});
        this.under.set_position(Math.round(this.cx - PILL.stack.card.w / 2), 0);
        /** Liquid glass instead of the solid fill (setting liquid-glass). */
        this.glass = o.glass ?? null;
        this._onGlassBar = Boolean(o.onGlassBar);
        const shape = {name: 'guava-pill-shape', width: W, height: SH};
        this.shape = this.glass ? new GlassView(shape) : new ShapeView({...shape, shape: PILL_SHAPE});
        if (this.glass) {
            this.frame.add_style_class_name('gl-glass');
            if (this.glass === 'light') this.frame.add_style_class_name('gl-light');
            if (!this._onGlassBar) this.frame.add_style_class_name('gl-darkbar');
            this.shape.setFloat('u_light', 0);
            flexOn(this.frame);
        }
        this.hit = new St.Button({name: 'guava-pill-hit', reactive: true, track_hover: true, can_focus: false});
        // Prebuilt peek views live here, above the hit area so an alert's buttons can be clicked; the layer itself takes no input
        this.content = new St.Widget({name: 'guava-pill-content', layout_manager: new Clutter.FixedLayout(), reactive: false, width: W, height: H});
        this.frame.add_child(this.scrim);
        this.frame.add_child(this.root);
        this.root.add_child(this.under);
        this.root.add_child(this.shape);
        this.root.add_child(this.hit);
        // The +N badge for notifications that folded unseen: a 30 px target around an 18 px dot on the pill's top-right corner
        this.badgeLabel = new St.Label({style_class: 'gl-badge', text: '+1', x_align: Clutter.ActorAlign.CENTER, y_align: Clutter.ActorAlign.CENTER});
        this.badge = new St.Button({name: 'guava-pill-badge', style_class: 'gl-badge-hit', reactive: true, can_focus: false, width: BADGE.hit, height: BADGE.hit,
            accessible_name: 'Missed notifications', opacity: 0, translation_y: PARK, child: this.badgeLabel});
        this.badge.set_pivot_point(0.5, 0.5);
        this.badge.set_position(Math.round(this.cx), 0);
        this.content.add_child(this.badge);
        this.root.add_child(this.content);
        Main.layoutManager.addTopChrome(this.frame);
        this.frame.dragging = false;
        const drag = on => () => { this.frame.dragging = on; };
        this._ovIds = [['window-drag-begin', true], ['window-drag-end', false], ['item-drag-begin', true], ['item-drag-end', false],
            ['hidden', false]].map(([sig, on]) => Main.overview.connect(sig, drag(on)));

        const rest = PILL.size.idle;
        /** The resting shape: idle, or compact while media plays (set by the bubbles layer). */
        this.rest = rest;
        this._target = {w: rest.w, h: rest.h, r: rest.r, top: PILL.top};
        this._springs = new Springs(this.root, {...VALUES, top: PILL.top}, v => this._apply(v)); // top: measured when the pill is built
        this._syncHit();
        this._last = {};
        for (const u of ['u_orbL', 'u_orbR', 'u_caps', 'u_desk', 'u_ghost']) this.shape.setFloat(u, ...OFF);
        this.shape.setFloat('u_goo', 0);
        this._springs.set({});
        this.shape.setFloat('u_size', W, SH);

        // has-pointer rather than hover: St's hover stays false for a virtual pointer on 51
        this._hoverId = this.hit.connect('notify::has-pointer', () => this.setHover(this.hit.has_pointer));
        // St.Button tracks the press itself on both versions (a gesture on 51, button signals on 50)
        this._pressId = this.hit.connect('notify::pressed', () => this.setPress(Boolean(this.hit.pressed)));
    }

    /** True while a spring is running (the frame clock is on); false when idle. */
    get animating() { return this._springs.playing; }

    /** Draw the current values once (a layer changed something while no spring runs). */
    refresh() { this._springs.set({}); }

    /** The spring driver, for the layers that add their own values. */
    get springs() { return this._springs; }

    /** Where the pill is heading (width, height, radius, top). */
    get target() { return this._target; }

    /** A layer: `apply(values, hoverScale)` runs after the shape's uniforms every frame; keep it to uniforms, translation, scale and opacity. */
    addLayer(layer) { this._layers.push(layer); }

    /** A layer that is being destroyed: no frame after this reaches it (a spring may still be running). */
    removeLayer(layer) { this._layers = this._layers.filter(l => l !== layer); }

    /** @param {{w:number, h:number, r:number, top?:number}} shape @param {string|object} token PILL.spring key or a spec */
    setShape(shape, token = 'snap') {
        const spec = typeof token === 'string' ? PILL.spring[token] : token;
        const t = {...this._target, ...shape};
        const o = this._target;
        // The same target again (a panel re-measuring itself while it opens) must not restart the running spring
        if (t.w === o.w && t.h === o.h && t.r === o.r && t.top === o.top && !spec.delay) return;
        this._target = t;
        // Width and radius lead, height follows slightly later
        this._springs.to({w: t.w, r: t.r, top: t.top}, spec);
        this._springs.to({h: t.h}, {...spec, duration: spec.duration * PILL.heightLead});
        this._syncHit();
    }

    /** An alert nudges the pill sideways: its centre released at -700 px/s on the peek spring. */
    nudge() { this._springs.kick('nx', PILL.alertNudge.velocity, PILL.spring.peek); }

    /** Fade the whole pill out (fullscreen) or back in. A hidden pill takes no input. */
    setVisible(on) {
        this._shown = on;
        this._syncReactive();
        this._springs.to({vis: on ? 1 : 0}, PILL.spring.snap);
    }

    /** The pill takes no clicks while a card is open (the card and the scrim do). */
    setHitEnabled(on) {
        this._hitOn = on;
        this._syncReactive();
    }

    _syncReactive() {
        const on = this._shown && this._hitOn && !this._tucked;
        if (this.hit.reactive !== on) this.hit.reactive = on;
    }

    /** The pill takes a card in: it squashes like a press and springs back, `delay` seconds from now. */
    squash(delay = 0) {
        const hold = PILL.stack.fold.squashHoldS;
        this._springs.to({prs: 1}, {...PILL.spring.press, delay});
        this._springs.to({prs: 0}, {...PILL.spring.snap, delay: delay + hold, chain: true});
    }

    /** The +N badge: n missed notifications (0 hides it); `delay` seconds from now. */
    setBadge(n, delay = 0) {
        if (n > 0) setText(this.badgeLabel, badgeText(n));
        this.badge.accessible_name = n > 0 ? `${n} missed notifications` : 'Missed notifications';
        this._springs.to({bd: n > 0 ? 1 : 0}, n > 0 ? {...BADGE.showSpring, delay} : {duration: BADGE.hideS});
    }

    setHover(on) {
        this._springs.to({hov: on ? 1 : 0}, PILL.spring.snap);
    }

    /**
     * The island's look at rest over a maximised or fullscreen window (setting island-covered-look): 'glass' (the
     * default), 'outline' (clear with a light ring) or 'clear' (nothing drawn). Anything else (an event, a panel, hover) brings the
     * glass back on the outline spring, gradually.
     */
    setRestLook(look) {
        if (look === this._look) return;
        this._look = look ?? 'glass';
        if (this._look !== 'glass') this._lookKind = this._look; // kept while the look eases back to glass
        this._springs.to({ol: this._look === 'glass' ? 0 : 1}, PILL.spring.outline);
    }

    /** Right click there: it slides up out of the screen and takes no clicks until `on` goes false. */
    setTucked(on) {
        if (on === Boolean(this._tucked)) return;
        this._tucked = on;
        this._syncReactive();
        this._springs.to({tk: on ? 1 : 0}, PILL.spring.snap);
    }

    setPress(on) { this._springs.to({prs: on ? 1 : 0}, on ? PILL.spring.press : PILL.spring.rebound); }

    /** Orbs as {x, y, r, k} in actor pixels, or null to hide. */
    setOrbs(left, right) {
        this.shape.setFloat('u_orbL', ...(left ? [left.x, left.y, left.r, left.k ?? PILL.goo.k] : OFF));
        this.shape.setFloat('u_orbR', ...(right ? [right.x, right.y, right.r, right.k ?? PILL.goo.k] : OFF));
    }

    /** Caps Lock circle {x, y, r, k} or null. */
    setCaps(c) { this.shape.setFloat('u_caps', ...(c ? [c.x, c.y, c.r, c.k ?? PILL.goo.k] : OFF)); }

    setDesk(c) { this.shape.setFloat('u_desk', ...(c ? [c.x, c.y, c.r, c.k ?? PILL.goo.k] : OFF)); }

    /** Ghost rect {x, y, hw, hh} (centre, half size) or null. */
    setGhost(g) { this.shape.setFloat('u_ghost', ...(g ? [g.x, g.y, g.hw, g.hh] : OFF)); }

    _syncHit() {
        // Reaches y = 0 (Fitts); set only when the target changes
        const t = this._target;
        const x = Math.round(this.cx - t.w / 2), y = 0, w = Math.round(t.w), h = Math.round(t.top + t.h);
        if (this.hit.x !== x || this.hit.y !== y) this.hit.set_position(x, y);
        if (this.hit.width !== w || this.hit.height !== h) this.hit.set_size(w, h);
    }

    _apply(v) {
        const fx = this.shape;
        const hover = 1 + (PILL.scale.hover - 1) * v.hov;
        // Hover and press belong to the resting pill: the bigger the shape grows (a peek, a panel), the less of them it keeps, so an
        // opening panel never wobbles with the click that opened it
        const keep = 1 - smooth(40, 110, v.h);
        const k = 1 + (hover + (PILL.scale.press - hover) * v.prs - 1) * keep;
        fx.setFloat('u_rect', this.cx + v.dx + v.nx, v.top + v.h / 2, v.w / 2, v.h / 2);
        const nx = Math.round(v.nx * 10) / 10;
        if (this._last.nx !== nx) { this._last.nx = nx; this.content.translation_x = nx; }
        fx.setFloat('u_r', Math.max(0, Math.min(v.r, v.h / 2, v.w / 2)));
        fx.setFloat('u_scale', k);
        // GNOME's search field colour at rest, its popover colour once the island grows into a card or panel
        const g = smooth(34, 72, v.h), F = PILL.fill;
        fx.setFloat('u_fill', ...F.rest.map((c, i) => (c + (F.open[i] - c) * g) / 255));
        fx.setFloat('u_shadow', smooth(40, 120, v.h));
        // Over a glass bar the island is the system's style at any height; over a black bar (not Guava's) it is dark at bar height
        if (this.glass) {
            fx.setFloat('u_light', this.glass !== 'light' ? 0 : this._onGlassBar ? 1 : smooth(34, 72, v.h));
            // The rim bends harder the further the shape still has to go, and relaxes as it arrives
            const t = this._target, away = Math.abs(t.w - v.w) / Math.max(t.w, v.w, 1) + Math.abs(t.h - v.h) / Math.max(t.h, v.h, 1);
            fx.setFloat('u_gel', 1 + Math.min(1, away));
        }
        // The rest look over a window (ol, hover gives the glass back), slid up out of the screen after a right click (tk)
        const ol = Math.min(1, Math.max(0, v.ol)) * (1 - Math.min(1, Math.max(0, v.hov)));
        fx.setFloat('u_outline', this._lookKind === 'outline' ? ol : 0);
        const opacity = Math.round(255 * Math.min(1, Math.max(0, v.vis)) * (this._lookKind === 'clear' ? 1 - ol : 1));
        if (this.root.opacity !== opacity) this.root.opacity = opacity;
        const ty = -Math.round(Math.max(0, v.tk) * (v.top + v.h + 16));
        if (this.root.translation_y !== ty) this.root.translation_y = ty;
        const last = this._last;
        const sy = v.top + v.h + PILL.stack.below;
        if (last.sy !== sy) { last.sy = sy; this.under.translation_y = sy; }
        // The badge rides the pill's top-right corner while the pill changes width
        const b = Math.min(1, Math.max(0, v.bd)), hidden = b <= 0.002;
        const bo = Math.round(255 * b), bs = BADGE.from + (1 - BADGE.from) * b;
        const bx = v.w / 2 - BADGE.rightInset - BADGE.hit / 2, by = hidden ? PARK : Math.max(v.top + BADGE.centerY, BADGE.size / 2 + BADGE.edge) - BADGE.hit / 2; // never above the screen's edge
        if (last.bo !== bo) { last.bo = bo; this.badge.opacity = bo; }
        if (last.bs !== bs) { last.bs = bs; this.badge.set_scale(bs, bs); }
        if (last.bx !== bx) { last.bx = bx; this.badge.translation_x = bx; }
        if (last.by !== by) { last.by = by; this.badge.translation_y = by; }
        for (const layer of this._layers) layer.apply(v, k);
        this._clipShape();
    }

    /**
     * The shader only runs where something is drawn: the shape's clip is the box around the pill, its circles and the ghost, plus
     * room for the shadow. Without it every frame shaded the whole 760 x 560 layer and damaged all of it.
     */
    _clipShape() {
        const fx = this.shape, M = 40;
        const [rx, ry, hw, hh] = fx.getFloat('u_rect'), sc = Math.max(1, fx.getFloat('u_scale')[0]);
        let x1 = rx - hw * sc, x2 = rx + hw * sc, y1 = ry - hh * sc, y2 = ry + hh * sc;
        let goo = 0;
        for (const u of ['u_orbL', 'u_orbR', 'u_caps', 'u_desk']) {
            const [x, y, r, k] = fx.getFloat(u);
            if (r > 0.5 && k > 0.01) goo = 1;
            if (r > 0.5) { x1 = Math.min(x1, x - r); x2 = Math.max(x2, x + r); y1 = Math.min(y1, y - r); y2 = Math.max(y2, y + r); }
        }
        const [gx, gy, gw, gh] = fx.getFloat('u_ghost');
        if (gw > 0.5) goo = 1;
        fx.setFloat('u_goo', goo);
        if (gw > 0.5) { x1 = Math.min(x1, gx - gw); x2 = Math.max(x2, gx + gw); y1 = Math.min(y1, gy - gh); y2 = Math.max(y2, gy + gh); }
        const cx = Math.max(0, Math.floor(x1 - M)), cy = Math.max(0, Math.floor(y1 - M));
        const cw = Math.min(this.W, Math.ceil(x2 + M)) - cx, ch = Math.min(PILL.surface.shapeH, Math.ceil(y2 + M)) - cy;
        const c = this._last.clip;
        if (c && c[0] === cx && c[1] === cy && c[2] === cw && c[3] === ch) return;
        this._last.clip = [cx, cy, cw, ch];
        fx.set_clip(cx, cy, Math.max(1, cw), Math.max(1, ch));
        if (this.glass) fx.region = [cx, cy, Math.max(1, cw), Math.max(1, ch)];
    }

    destroy() {
        for (const id of this._ovIds) Main.overview.disconnect(id);
        this.hit.disconnect(this._hoverId);
        this.hit.disconnect(this._pressId);
        this._springs.destroy();
        Main.layoutManager.removeChrome(this.frame);
        this.frame.destroy();
    }
}
