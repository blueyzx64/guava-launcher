import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';

/**
 * A flat shape drawn by a fragment shader (the island's morphing scene, a card's rounded box). Nothing behind it is read: `shape` is
 * {decl, code}; the code sees `p` (the position in the actor, logical px) and `u_px` (one device pixel) and writes cogl_color_out
 * (premultiplied, times cogl_color_in.a, the paint opacity). Its uniforms are set with setFloat.
 */
const HEAD = 'uniform float u_w; uniform float u_h; uniform float u_px;\n';
const MAIN_HEAD = 'vec2 p = cogl_tex_coord0_in.xy * vec2(u_w, u_h);\n';

const snippets = new Map();
function snippet(decl, code) {
    const key = decl + '\n' + code;
    let s = snippets.get(key);
    if (!s) {
        s = Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, HEAD + decl, null);
        s.set_replace(MAIN_HEAD + code);
        snippets.set(key, s);
    }
    return s;
}

/** A rounded rectangle of one colour (u_radius, u_fill rgba). */
export const RECT_SHAPE = Object.freeze({
    decl: 'uniform float u_radius; uniform vec4 u_fill;',
    code: `
    vec2 size = vec2(u_w, u_h);
    vec2 q = abs(p - size * 0.5) - (size * 0.5 - vec2(u_radius));
    float d = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - u_radius;
    float a = clamp(0.5 - d / u_px, 0.0, 1.0) * u_fill.a;
    cogl_color_out = vec4(u_fill.rgb * a, a) * cogl_color_in.a;`,
});

const ShapeEffect = GObject.registerClass({GTypeName: 'GuavaShapeEffect'}, class ShapeEffect extends Clutter.Effect {
    _init(view) {
        super._init();
        this._v = view;
        this._ctx = null;
        this.pipeline = null;
        this._box = new Clutter.ActorBox();
        this._color = new Cogl.Color();
    }

    vfunc_paint_node(node, _ctx) {
        const actor = this.get_actor();
        const w = actor.width, h = actor.height;
        if (w >= 1 && h >= 1) {
            const ctx = global.stage.context.get_backend().get_cogl_context();
            if (!this.pipeline || this._ctx !== ctx) {
                this._ctx = ctx;
                this.pipeline = Cogl.Pipeline.new(ctx);
                // A layer, so the shader has texture coordinates (its pixels are never read: the snippet replaces the fragment)
                const tex = Cogl.Texture2D.new_with_size(ctx, 1, 1);
                tex.allocate();
                this.pipeline.set_layer_texture(0, tex);
                this.pipeline.add_snippet(snippet(this._v._shape.decl, this._v._shape.code));
                this._v._uniformsTo(this.pipeline);
            }
            const p = this.pipeline;
            p.set_uniform_1f(p.get_uniform_location('u_w'), w);
            p.set_uniform_1f(p.get_uniform_location('u_h'), h);
            p.set_uniform_1f(p.get_uniform_location('u_px'), 1 / (actor.get_resource_scale?.() || 1));
            const a = actor.get_paint_opacity() / 255;
            this._color.init_from_4f(a, a, a, a);
            p.set_color(this._color);
            this._box.init(0, 0, w, h);
            const pn = new Clutter.PipelineNode(p);
            pn.set_name('GuavaShape');
            pn.add_texture_rectangle(this._box, 0, 0, 1, 1);
            node.add_child(pn);
        }
        node.add_child(new Clutter.ActorNode(actor, -1));
    }
});

export const ShapeView = GObject.registerClass({GTypeName: 'GuavaShapeView'}, class ShapeView extends Clutter.Actor {
    _init({shape = RECT_SHAPE, radius = 0, fill = [54 / 255, 54 / 255, 58 / 255, 1], ...props} = {}) {
        super._init({reactive: false, ...props});
        this._shape = shape;
        this._u = new Map();
        if (shape === RECT_SHAPE) {
            this._u.set('u_radius', [radius]);
            this._u.set('u_fill', fill);
        }
        this._fx = new ShapeEffect(this);
        this.add_effect(this._fx);
    }

    setRadius(r) { this.setFloat('u_radius', r); }

    /** A float, vec2, vec3 or vec4 uniform of the shape; an unchanged value costs nothing. */
    setFloat(name, ...values) {
        const old = this._u.get(name);
        if (old && old.length === values.length && old.every((v, i) => v === values[i])) return;
        this._u.set(name, values);
        if (this._fx.pipeline) this._uniform(this._fx.pipeline, name, values);
        this.queue_redraw();
    }

    getFloat(name) { return this._u.get(name); }

    _uniform(p, name, values) {
        const loc = p.get_uniform_location(name);
        if (values.length === 1) p.set_uniform_1f(loc, values[0]);
        else p.set_uniform_float(loc, values.length, 1, values);
    }

    _uniformsTo(p) { for (const [name, values] of this._u) this._uniform(p, name, values); }
});
