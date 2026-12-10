// SPDX-License-Identifier: GPL-3.0-or-later
// Adapted from Blur my Shell (https://github.com/aunetx/blur-my-shell, GPL-3.0-or-later, Copyright the Blur my Shell authors):
// src/render/backdrop/{capture,damage,painted_view}.js (what is behind copied from the stage view, damaged parts only) and
// src/effects/blur/{dual_kawase_blur,kawase_passes}.js (the blur as down- and upsampling passes in paint nodes).
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Mtk from 'gi://Mtk';
import St from 'gi://St';

import {CODE, DECL} from './shader.js';

/** A view that copies what is behind it from the stage view, blurs it at two strengths and draws it as glass (shader.js). */

// The stage view being painted: a capture only happens in a view's paint (a screenshot or screencast paints the stage into a
// framebuffer of its own: the last blur is shown there)
let paintedView = null;
let tracking = 0;
const views = new Set();
const look = {clear: 0.5, refract: 0.5}; // the user's transparency and refraction, 0..1

/** How see-through the glass is and how far its rim bends what is behind, each 0..1 (0.5 as designed). */
export function setGlassLook(clear, refract) {
    look.clear = clear;
    look.refract = refract;
    for (const v of views) v.queue_redraw();
}

function track() {
    if (tracking++) return;
    const s = global.stage;
    track.ids = [s.connect('before-paint', (_s, v) => { paintedView = v; paintSerial++; }), s.connect('after-paint', () => { paintedView = null; })];
}

function untrack() {
    if (--tracking) return;
    for (const id of track.ids) global.stage.disconnect(id);
    paintedView = null;
    if (overLater) global.compositor.get_laters().remove(overLater);
    overLater = 0;
    pendingOver.clear();
    snippets.clear(); // the last glass is gone (Guava turned off): nothing of the GPU's is kept
    box = color = null;
}

/**
 * What is behind `actor` changed outside this frame's redraw: it, and every glass over it, is drawn whole next frame. Asked during the
 * paint, the redraws are queued just before the next frame: queued inside the paint they came back as partial redraws again, and two
 * overlapping glasses (a menu and the top bar) kept redrawing each other every frame, the menu's blur dropping out in strips.
 */
const pendingOver = new Set();
let overLater = 0;
// The paint those redraws make only repeats what was there (nothing behind changed): a partial copy in it spreads no further, or
// glasses that overlap (the pill's, the bar's, a menu's) would wake each other every frame for good
let paintSerial = 0, quietSerial = -1;
function redrawOver(actor) {
    pendingOver.add(actor);
    if (overLater) return;
    overLater = global.compositor.get_laters().add(Meta.LaterType.BEFORE_REDRAW, () => {
        overLater = 0;
        const list = [...pendingOver];
        pendingOver.clear();
        const all = new Set();
        for (const actor of list) {
            if (!actor.mapped) continue;
            all.add(actor);
            const a = actor.get_transformed_extents();
            const hit = b => a.origin.x < b.origin.x + b.size.width && b.origin.x < a.origin.x + a.size.width &&
                a.origin.y < b.origin.y + b.size.height && b.origin.y < a.origin.y + a.size.height;
            for (const v of views) if (v.mapped && hit(v.get_transformed_extents())) all.add(v);
        }
        for (const v of all) v.queue_redraw();
        quietSerial = paintSerial + 1;
        return GLib.SOURCE_REMOVE;
    });
}

const blitFb = Cogl.Framebuffer.prototype.blit ? (src, ...a) => src.blit(...a) : Cogl.blit_framebuffer;
const level = (n, k) => Math.max(1, Math.ceil(n / 2 ** k));

function target(ctx, w, h) {
    const texture = Cogl.Texture2D.new_with_size(ctx, w, h);
    texture.set_components(Cogl.TextureComponents.RGBA);
    texture.allocate();
    const fb = Cogl.Offscreen.new_with_texture(texture);
    fb.allocate();
    fb.clear4f(Cogl.BufferBit.COLOR, 0, 0, 0, 0);
    const layer = Cogl.Pipeline.new(ctx);
    layer.set_layer_texture(0, texture);
    return {texture, fb, layer, cw: w, ch: h, w: 0, h: 0};
}

function sized(t, w, h) {
    t.w = w;
    t.h = h;
    t.fb.set_viewport(0, 0, w, h);
    t.fb.orthographic(0, 0, w, h, -1, 1);
}

const snippets = new Map();
function snippet(decl, code) {
    const key = decl + '\n' + code;
    let s = snippets.get(key);
    if (!s) {
        s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, decl, null);
        s.set_replace(code);
        snippets.set(key, s);
    }
    return s;
}

function pass(ctx, texture, decl, code) {
    const p = Cogl.Pipeline.new(ctx);
    p.set_layer_texture(0, texture);
    p.set_layer_filters(0, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
    p.set_layer_wrap_mode(0, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
    p.add_snippet(snippet(decl, code));
    return p;
}

// One box for every rectangle a pass draws and one colour (made on the first paint, not when the module loads)
let box = null, color = null;
function rect(w, h) {
    box ??= new Clutter.ActorBox();
    box.init(0, 0, w, h);
    return box;
}

function place(x, y, w, h) {
    box.init(x, y, x + w, y + h);
    return box;
}

const BAR_OVERHANG = 60;
const set1 = (p, name, v) => p.set_uniform_1f(p.get_uniform_location(name), v);

// Dual Kawase (the source clamped to the part of its texture in use: textures keep headroom while a glass grows)
const PASS_DECL = 'uniform float u_hx; uniform float u_hy; uniform float u_mx; uniform float u_my;\n' +
    '#define S(uv) texture2D(cogl_sampler0, min(uv, vec2(u_mx, u_my)))\n';
const DOWN = `vec2 uv = cogl_tex_coord0_in.xy; vec2 h = vec2(u_hx, u_hy);
cogl_color_out = (S(uv) * 4.0 + S(uv - h) + S(uv + h) + S(uv + vec2(h.x, -h.y)) + S(uv - vec2(h.x, -h.y))) / 8.0;`;
const UP = `vec2 uv = cogl_tex_coord0_in.xy; vec2 h = vec2(u_hx, u_hy);
vec4 s = S(uv + vec2(-h.x * 2.0, 0.0)) + S(uv + vec2(h.x * 2.0, 0.0)) + S(uv + vec2(0.0, h.y * 2.0)) + S(uv + vec2(0.0, -h.y * 2.0));
s += (S(uv + vec2(-h.x, h.y)) + S(uv + vec2(h.x, h.y)) + S(uv + vec2(h.x, -h.y)) + S(uv + vec2(-h.x, -h.y))) * 2.0;
cogl_color_out = s / 12.0;`;

const CaptureEffect = GObject.registerClass({GTypeName: 'GuavaGlassEffect'}, class CaptureEffect extends Clutter.Effect {
    _init(view) {
        super._init();
        this._v = view;
        this._ctx = null;
        this._cap = null; // the copy of what is behind, device px
        this._passes = [];
        this._out = null;
        this._ready = false;
    }

    _ensure(ctx, w, h) {
        if (this._ctx !== ctx || !this._cap || this._cap.cw < w || this._cap.ch < h) {
            // Room to grow without remaking the textures; the island names its largest size, as it grows through all of them
            // within one opening
            const k = this.get_actor().get_resource_scale?.() || 1, most = this._v.most ?? [0, 0];
            const cw = Math.max(Math.ceil(w * 1.25), Math.ceil(most[0] * k)), ch = Math.max(Math.ceil(h * 1.25), Math.ceil(most[1] * k));
            const make = k => target(ctx, level(cw, k), level(ch, k));
            this._ctx = ctx;
            this._cap = make(0);
            const d = [this._cap, make(1), make(2), make(3), make(4)];
            const far3 = make(3), far = make(2), soft = make(1);
            const step = (src, dst, code) => ({src, dst, p: pass(ctx, src.texture, PASS_DECL, code)});
            // Down to a sixteenth, then up twice for the far blur; the frost comes up from a quarter
            this._passes = [step(d[0], d[1], DOWN), step(d[1], d[2], DOWN), step(d[2], d[3], DOWN), step(d[3], d[4], DOWN),
                step(d[4], far3, UP), step(far3, far, UP), step(d[2], soft, UP)];
            this._levels = [[this._cap, 0], [d[1], 1], [d[2], 2], [d[3], 3], [d[4], 4], [far3, 3], [far, 2], [soft, 1]];
            this._soft = soft;
            this._far = far;
            this._out = pass(ctx, soft.texture, DECL, CODE);
            for (const [i, t] of [[1, this._cap], [2, far]]) {
                this._out.set_layer_texture(i, t.texture);
                this._out.set_layer_filters(i, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
                this._out.set_layer_wrap_mode(i, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
            }
            this._v._uniformsTo(this._out);
            this._ready = false;
        }
        if (this._cap.w !== w || this._cap.h !== h) {
            for (const [t, k] of this._levels) sized(t, level(w, k), level(h, k));
            this._ready = false;
        }
    }

    /** The part of this view (device px) under the actor: copy origin and size, where it lands in the capture. */
    _geometry(actor, view, [rx, ry, rw, rh]) {
        const L = view.layout, sc = view.get_scale(), fb = view.get_framebuffer();
        const vs = actor.get_abs_allocation_vertices(); // top left, top right, bottom left, bottom right; no rotation here
        const kx = (vs[1].x - vs[0].x) / actor.width, ky = (vs[2].y - vs[0].y) / actor.height;
        const xs = [rx, rx + rw].map(v => (vs[0].x + v * kx - L.x) * sc), ys = [ry, ry + rh].map(v => (vs[0].y + v * ky - L.y) * sc);
        const x = Math.floor(Math.min(...xs) + 1e-3), y = Math.floor(Math.min(...ys) + 1e-3);
        const w = Math.max(1, Math.ceil(Math.max(...xs) - 1e-3) - x), h = Math.max(1, Math.ceil(Math.max(...ys) - 1e-3) - y);
        if (![x, y, w, h].every(Number.isFinite)) return null;
        // Only the part on screen is copied and drawn: rows past an edge (the bar sliding away) would keep what was copied before
        const sx = Math.max(0, x), sy = Math.max(0, y);
        const cw = Math.min(x + w, fb.get_width()) - sx, ch = Math.min(y + h, fb.get_height()) - sy;
        if (cw < 1 || ch < 1) return null;
        const vis = cw === w && ch === h ? [rx, ry, rw, rh] : [rx + (sx - x) / (sc * kx), ry + (sy - y) / (sc * ky), cw / (sc * kx), ch / (sc * ky)];
        return {sx, sy, cw, ch, vis, L, sc};
    }

    /** The rectangles of the copy this frame repaints (the rest of the view still shows the last frame, with this glass on it). */
    _damage(ctx, g) {
        const full = [{x: g.sx, y: g.sy, w: g.cw, h: g.ch}];
        const clip = ctx.get_redraw_clip();
        if (!clip) return {rects: full, whole: true};
        const rects = [];
        const it = new Mtk.RegionIterator();
        let area = 0;
        for (it.init(clip); !it.at_end(); it.next()) {
            const r = it.rectangle;
            // Outward to whole device pixels (the view repaints every pixel the clip touches): rounding inward at a fractional scale
            // left a 1 px row of the copy unrefreshed, a stale line in the glass
            const x1 = Math.max(g.sx, Math.floor((r.x - g.L.x) * g.sc)), y1 = Math.max(g.sy, Math.floor((r.y - g.L.y) * g.sc));
            const x2 = Math.min(g.sx + g.cw, Math.ceil((r.x + r.width - g.L.x) * g.sc));
            const y2 = Math.min(g.sy + g.ch, Math.ceil((r.y + r.height - g.L.y) * g.sc));
            if (x2 > x1 && y2 > y1) { rects.push({x: x1, y: y1, w: x2 - x1, h: y2 - y1}); area += (x2 - x1) * (y2 - y1); }
        }
        return {rects, whole: area >= g.cw * g.ch};
    }

    vfunc_paint_node(node, ctx) {
        const actor = this.get_actor();
        const view = paintedView;
        const region = this._v.region ?? [0, 0, actor.width, actor.height];
        if (region[2] >= 1 && region[3] >= 1 && view && !actor.is_in_clone_paint()) {
            const g = this._geometry(actor, view, region);
            if (g) {
                const fb = view.get_framebuffer();
                this._vis = g.vis;
                this._ensure(fb.get_context(), g.cw, g.ch);
                const {rects, whole} = this._ready ? this._damage(ctx, g) : {rects: [{x: g.sx, y: g.sy, w: g.cw, h: g.ch}], whole: true};
                for (const r of rects) blitFb(fb, this._cap.fb, r.x, r.y, r.x - g.sx, r.y - g.sy, r.w, r.h);
                if (rects.length) this._blur(node);
                this._ready = true;
                if (rects.length && !whole && paintSerial !== quietSerial) redrawOver(actor);
            }
        }
        if (this._ready) this._output(node, this._vis);
        node.add_child(new Clutter.ActorNode(actor, -1));
    }

    _blur(node) {
        for (const {src, dst, p} of this._passes) {
            set1(p, 'u_hx', 0.5 / src.cw);
            set1(p, 'u_hy', 0.5 / src.ch);
            set1(p, 'u_mx', (src.w - 0.5) / src.cw);
            set1(p, 'u_my', (src.h - 0.5) / src.ch);
            const layer = Clutter.LayerNode.new_to_framebuffer(dst.fb, dst.layer);
            layer.set_name('GuavaGlassPass');
            node.add_child(layer);
            const pn = new Clutter.PipelineNode(p);
            pn.add_texture_rectangle(rect(dst.w, dst.h), 0, 0, src.w / src.cw, src.h / src.ch);
            layer.add_child(pn);
        }
    }

    _output(node, [x, y, w, h]) {
        const o = this._out;
        if (this._v.dressed) { // a widget's own box and corners, as laid out and styled now
            const actor = this.get_actor();
            // A bar's shape runs past its sides and top, so only its lower edge is an edge of glass
            const m = this._v.bar ? BAR_OVERHANG : 0;
            o.set_uniform_float(o.get_uniform_location('u_rect'), 4, 1,
                [actor.width / 2, (actor.height - m) / 2, actor.width / 2 + m, (actor.height + m) / 2]);
            set1(o, 'u_r', Math.min(actor.get_theme_node().get_border_radius(St.Corner.TOPLEFT), actor.width / 2, actor.height / 2));
        }
        set1(o, 'u_w', w);
        set1(o, 'u_h', h);
        o.set_uniform_float(o.get_uniform_location('u_org'), 2, 1, [x, y]);
        [this._soft, this._cap, this._far].forEach((t, i) => o.set_uniform_float(o.get_uniform_location(`u_max${i}`), 2, 1, [t.w / t.cw, t.h / t.ch]));
        set1(o, 'u_px', 1 / (this.get_actor().get_resource_scale?.() || 1));
        set1(o, 'u_clear', look.clear);
        set1(o, 'u_refract', look.refract);
        const a = this.get_actor().get_paint_opacity() / 255;
        color ??= new Cogl.Color();
        color.init_from_4f(a, a, a, a);
        o.set_color(color);
        const pn = new Clutter.PipelineNode(o);
        pn.set_name('GuavaGlass');
        pn.add_texture_rectangle(place(x, y, w, h), 0, 0, this._soft.w / this._soft.cw, this._soft.h / this._soft.ch);
        node.add_child(pn);
    }
});

/** Takes ShapeView's place: the same setFloat/getFloat, plus `region` [x, y, w, h], the part of the actor that has glass. */
export const GlassView = GObject.registerClass({GTypeName: 'GuavaGlassView'}, class GlassView extends Clutter.Actor {
    _init(props = {}) {
        super._init({reactive: false, ...props});
        this._u = new Map([['u_flat', [0]], ['u_lens', [0]], ['u_bar', [0]], ['u_deep', [0]]]);
        this.region = null;
        this.most = null; // [w, h] the region can reach
        this._fx = new CaptureEffect(this);
        this.add_effect(this._fx);
        track();
        views.add(this);
        this.connect('destroy', () => { views.delete(this); untrack(); });
    }

    /** A float, vec2, vec3 or vec4 uniform of the shader; an unchanged value costs nothing. */
    setFloat(name, ...values) {
        const old = this._u.get(name);
        if (old && old.length === values.length && old.every((v, i) => v === values[i])) return;
        this._u.set(name, values);
        if (this._fx._out) this._uniform(this._fx._out, name, values);
        this.queue_redraw();
    }

    getFloat(name) { return this._u.get(name); }

    setRadius(r) { this.setFloat('u_r', r); }

    _uniform(p, name, values) {
        const loc = p.get_uniform_location(name);
        if (values.length === 1) p.set_uniform_1f(loc, values[0]);
        else p.set_uniform_float(loc, values.length, 1, values);
    }

    _uniformsTo(p) { for (const [name, values] of this._u) this._uniform(p, name, values); }
});

const OFF = [0, 0, 0, 0];

/** A plain rounded box of glass of a fixed size (the notification cards). */
export function glassBox(w, h, r) {
    const g = new GlassView({width: w, height: h});
    for (const u of ['u_orbL', 'u_orbR', 'u_caps', 'u_desk', 'u_ghost']) g.setFloat(u, ...OFF);
    g.setFloat('u_rect', w / 2, h / 2, w / 2, h / 2);
    g.setFloat('u_r', r);
    for (const [u, value] of [['u_scale', 1], ['u_goo', 0], ['u_shadow', 0], ['u_outline', 0]]) g.setFloat(u, value);
    return g;
}

const dressed = new WeakMap(); // widget -> {mode, effect, id}

// Every uniform of the shader is given: one left alone can keep what another glass last set in the shared program
function uniforms(p, bar, lens, deep) {
    const floats = [['u_scale', 1], ['u_flat', 1], ['u_lens', lens ? 1 : 0], ['u_bar', bar ? 1 : 0],
        ['u_goo', 0], ['u_shadow', 0], ['u_outline', 0], ['u_deep', deep ? 1 : 0]];
    for (const [name, v] of floats) set1(p, name, v);
    for (const name of ['u_orbL', 'u_orbR', 'u_caps', 'u_desk', 'u_ghost']) p.set_uniform_float(p.get_uniform_location(name), 4, 1, OFF);
}

/**
 * Glass lying on a glass (a keyboard's keys): drawn from the surface's own copy of what is behind, with no capture or blur of
 * its own, so forty keys cost forty draws.
 */
export const LensEffect = GObject.registerClass({GTypeName: 'GuavaLensEffect'}, class LensEffect extends Clutter.Effect {
    _init(surface) {
        super._init();
        this._surface = surface;
        this._from = null; // the surface's copy this pipeline reads: remade when the surface grows
        this._out = null;
    }

    vfunc_paint_node(node, _ctx) {
        const fx = dressed.get(this._surface)?.effect;
        if (fx?._ready) this._draw(node, this.get_actor(), fx);
        node.add_child(new Clutter.ActorNode(this.get_actor(), -1));
    }

    _draw(node, actor, fx) {
        if (this._from !== fx._cap) {
            this._from = fx._cap;
            this._out = pass(fx._ctx, fx._soft.texture, DECL, CODE);
            for (const [i, t] of [[1, fx._cap], [2, fx._far]]) {
                this._out.set_layer_texture(i, t.texture);
                this._out.set_layer_filters(i, Cogl.PipelineFilter.LINEAR, Cogl.PipelineFilter.LINEAR);
                this._out.set_layer_wrap_mode(i, Cogl.PipelineWrapMode.CLAMP_TO_EDGE);
            }
            uniforms(this._out, false, false, dressed.get(this._surface).deep);
        }
        const o = this._out, [w, h] = [actor.width, actor.height], [vx, vy, W, H] = fx._vis;
        const [x, y] = actor.get_transformed_position(), [sx, sy] = this._surface.get_transformed_position();
        const [ox, oy] = [x - sx - vx, y - sy - vy];
        o.set_uniform_float(o.get_uniform_location('u_rect'), 4, 1, [w / 2, h / 2, w / 2, h / 2]);
        o.set_uniform_float(o.get_uniform_location('u_org'), 2, 1, [-ox, -oy]);
        set1(o, 'u_r', Math.min(actor.get_theme_node().get_border_radius(St.Corner.TOPLEFT), w / 2, h / 2));
        set1(o, 'u_w', W);
        set1(o, 'u_h', H);
        [fx._soft, fx._cap, fx._far].forEach((t, i) => o.set_uniform_float(o.get_uniform_location(`u_max${i}`), 2, 1, [t.w / t.cw, t.h / t.ch]));
        set1(o, 'u_px', 1 / (actor.get_resource_scale?.() || 1));
        set1(o, 'u_clear', look.clear);
        set1(o, 'u_refract', look.refract);
        const a = actor.get_paint_opacity() / 255;
        color ??= new Cogl.Color();
        color.init_from_4f(a, a, a, a);
        o.set_color(color);
        const pn = new Clutter.PipelineNode(o);
        pn.set_name('GuavaLens');
        const [mx, my] = [fx._soft.w / fx._soft.cw, fx._soft.h / fx._soft.ch];
        pn.add_texture_rectangle(place(0, 0, w, h), ox / W * mx, oy / H * my, (ox + w) / W * mx, (oy + h) / H * my);
        node.add_child(pn);
    }
});

/**
 * Liquid glass behind any St widget, in its own rounded box: the effect draws it under the widget, so it moves and fades with it.
 * `mode` is 'dark' or null (solid, as without Guava's glass); the stylesheet clears the fill of what has gl-glass.
 */
export function setGlass(actor, mode, {bar = false, lens = bar, deep = false} = {}) {
    const old = dressed.get(actor);
    if ((old?.mode ?? null) === mode) return;
    if (old) {
        actor.disconnect(old.id);
        actor.remove_effect(old.effect);
        actor.offscreen_redirect = old.redirect;
        release(old.held);
        forget(actor);
        actor.remove_style_class_name('gl-glass');
    }
    if (!mode) return;
    const host = {dressed: true, bar, region: null, _uniformsTo: p => uniforms(p, bar, lens, deep)};
    const effect = new CaptureEffect(host);
    track();
    views.add(actor);
    // An actor kept as a picture of itself (GNOME's top bar) is only painted when it changes: glass must paint when what is behind does
    const redirect = actor.offscreen_redirect;
    actor.offscreen_redirect = redirect & Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
    actor.add_effect(effect);
    actor.add_style_class_name('gl-glass');
    const held = hold(actor.get_parent());
    dressed.set(actor, {mode, effect, redirect, held, deep, id: actor.connect('destroy', () => {
        release(held);
        forget(actor);
    })});
}

// The same for what the glass sits inside: GNOME keeps a menu (its BoxPointer) and the dash as pictures, so the glass in them
// was painted once and showed what was behind as it opened. They still composite as one while fading
const kept = new Map(); // ancestor -> {n glasses inside, redirect to give back, handler ids}

function hold(actor) {
    const held = [];
    for (; actor; actor = actor.get_parent()) {
        let k = kept.get(actor);
        if (!k) {
            if (!(actor.offscreen_redirect & Clutter.OffscreenRedirect.ALWAYS)) continue;
            const a = actor;
            const live = Clutter.OffscreenRedirect.AUTOMATIC_FOR_OPACITY;
            const entry = k = {n: 0, redirect: a.offscreen_redirect, ids: [a.connect('destroy', () => kept.delete(a))]};
            kept.set(a, k);
            a.offscreen_redirect = live;
            // Another extension may ask for the picture again (Global Menu does on its own menus, after they are dressed)
            entry.ids.push(a.connect('notify::offscreen-redirect', () => {
                if (a.offscreen_redirect === live) return;
                entry.redirect = a.offscreen_redirect;
                a.offscreen_redirect = live;
            }));
        }
        k.n++;
        held.push(actor);
    }
    return held;
}

function release(held) {
    for (const actor of held) {
        const k = kept.get(actor);
        if (!k || --k.n) continue;
        kept.delete(actor);
        for (const id of k.ids) actor.disconnect(id);
        actor.offscreen_redirect = k.redirect;
    }
}

function forget(actor) {
    dressed.delete(actor);
    views.delete(actor);
    untrack();
}
