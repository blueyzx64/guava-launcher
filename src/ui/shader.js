import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import GObject from 'gi://GObject';
import Shell from 'gi://Shell';

// GNOME 51 removed Shell.GLSLEffect; Clutter.ShaderEffect has no static-snippet vfunc on 50. Feature check, not version string.
const USE_SHADER_EFFECT = !Shell.GLSLEffect;

const classes = new Map();

// Shared by both classes (plain methods can be added after registration; vfuncs cannot)
const methods = {
    setFloat(uniform, ...values) {
        const old = this._u.get(uniform);
        if (old && old.length === values.length && old.every((v, i) => v === values[i])) return;
        this._u.set(uniform, values);
        if (!this._painting && this.get_actor()) this.queue_repaint();
    },

    getFloat(uniform) { return this._u.get(uniform); },

    // `onPaint(effect)` (optional) may set uniforms that depend on the actor's current size; it queues no repaint
    _beforePaint() {
        this._texRect();
        if (this.onPaint) {
            this._painting = true;
            this.onPaint(this);
            this._painting = false;
        }
        this._apply();
    },

    // The offscreen texture is the actor's paint box, which Clutter pads (by 3 px, starting about 2 px above and left of the
    // actor) so its size stays stable: a shader must not map its texture coordinates onto the bare actor size, or every
    // shape it draws is shifted by up to 2 px. u_tex = (x, y, w, h) of the texture in actor-local pixels.
    _texRect() {
        const a = this.get_actor();
        if (!a) return;
        let r = [0, 0, a.width, a.height];
        const [ok, box] = a.get_paint_box();
        if (ok && a.width > 0 && a.height > 0) {
            const [ax, ay] = a.get_transformed_position();
            const [tw, th] = a.get_transformed_size();
            const sx = tw / a.width || 1, sy = th / a.height || 1;
            // Clutter's _clutter_actor_box_enlarge_for_effects: size rounded, far edge ceil(+0.75), then 3 px more
            const w = Math.round(box.x2 - box.x1), h = Math.round(box.y2 - box.y1);
            const x2 = Math.ceil(box.x2 + 0.75), y2 = Math.ceil(box.y2 + 0.75);
            const x1 = x2 - w - 3, y1 = y2 - h - 3;
            r = [(x1 - ax) / sx, (y1 - ay) / sy, (w + 3) / sx, (h + 3) / sy];
        }
        const old = this._u.get('u_tex');
        if (!old || old.some((v, i) => v !== r[i])) this._u.set('u_tex', r);
        // u_px: one device pixel in logical pixels, so edges stay one device pixel soft on a 2x screen
        const px = 1 / (a.get_resource_scale?.() || 1);
        if (this._u.get('u_px')?.[0] !== px) this._u.set('u_px', [px]);
    },

    _apply() {
        for (const [uniform, values] of this._u) {
            if (USE_SHADER_EFFECT) {
                this.set_uniform_float(uniform, values.length, values);
            } else {
                // The location is only known once the pipeline exists, so it is looked up at paint time
                let loc = this._loc.get(uniform);
                if (loc === undefined) { loc = this.get_uniform_location(uniform); this._loc.set(uniform, loc); }
                this.set_uniform_float(loc, values.length, values);
            }
        }
    },
};

/**
 * A fragment-shader effect class for `decl` (declarations) and `main`, which runs after the actor's own pixels are in cogl_color_out
 * (premultiplied) to mask or tint them.
 * Registered once per `name` (GTypes cannot be registered twice). Instances expose
 * `setFloat(name, ...values)` for float/vec2/vec3/vec4 uniforms (no arrays) and `getFloat(name)`.
 * A changed value queues a repaint; an unchanged one costs nothing. `u_tex` is declared and set for every effect (see _texRect).
 */
export function shaderEffectClass(name, decl, main) {
    if (classes.has(name)) return classes.get(name);
    // Every effect gets u_tex (see _texRect): the actor-local pixel under this fragment is u_tex.xy + cogl_tex_coord0_in.xy * u_tex.zw
    decl = `uniform vec4 u_tex;\nuniform float u_px;\n${decl}`;
    let cls;
    if (USE_SHADER_EFFECT) {
        cls = GObject.registerClass({GTypeName: name}, class extends Clutter.ShaderEffect {
            constructor() {
                super();
                this._u = new Map();
            }

            vfunc_get_static_snippet() {
                return Cogl.Snippet.new(Cogl.SnippetHook.FRAGMENT, decl, main);
            }

            vfunc_paint_target(node, ctx) {
                this._beforePaint();
                super.vfunc_paint_target(node, ctx);
            }
        });
    } else {
        cls = GObject.registerClass({GTypeName: name}, class extends Shell.GLSLEffect {
            constructor() {
                super();
                this._u = new Map();
                this._loc = new Map();
            }

            vfunc_build_pipeline() {
                this.add_glsl_snippet(Cogl.SnippetHook.FRAGMENT, decl, main, false);
            }

            vfunc_paint_target(node, ctx) {
                this._beforePaint();
                super.vfunc_paint_target(node, ctx);
            }
        });
    }
    Object.assign(cls.prototype, methods);
    classes.set(name, cls);
    return cls;
}

/** Rounds a picture's corners: its own pixels are kept and faded outside a rounded rectangle of u_size and radius u_r. */
export const RoundEffect = shaderEffectClass('GuavaRoundEffect', `
uniform vec2 u_size; uniform float u_r;
float roundDist(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}`, `
    vec2 p = u_tex.xy + cogl_tex_coord0_in.xy * u_tex.zw - u_size * 0.5;
    cogl_color_out *= 1.0 - smoothstep(-0.75 * u_px, 0.75 * u_px, roundDist(p, u_size * 0.5, u_r));
`);
