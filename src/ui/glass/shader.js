// The glass material (approved look) drawn over the island's shape scene (ui/islandShape.js).
// p is in logical px inside the actor. Layers: 0 frosted, 1 sharp, 2 far blur; they cover the region at u_org of size u_w x u_h.
import {SCENE} from '../islandShape.js';

export const DECL = `
uniform float u_w; uniform float u_h; uniform vec2 u_org; uniform vec2 u_max0; uniform vec2 u_max1; uniform vec2 u_max2;
uniform float u_px; uniform float u_flat; uniform float u_lens; uniform float u_bar;
uniform float u_shadow; uniform float u_outline; uniform float u_goo; uniform float u_deep;
// the user's look, 0.5 as designed: u_clear 1 drops the frost and tint, u_refract 1 bends the rim twice as far
uniform float u_clear; uniform float u_refract;
${SCENE}
vec2 uvAt(vec2 q) { return clamp((q - u_org) / vec2(u_w, u_h), 0.0, 1.0); }
vec3 softAt(vec2 q) { return texture2D(cogl_sampler0, uvAt(q) * u_max0).rgb; }
vec3 sharpAt(vec2 q) { return texture2D(cogl_sampler1, uvAt(q) * u_max1).rgb; }
vec3 farAt(vec2 q) { return texture2D(cogl_sampler2, uvAt(q) * u_max2).rgb; }
float lum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
// a soft ceiling on brightness, so light text reads over white windows too
vec3 tone(vec3 g, float top) {
    float y = lum(g), k = top * 0.86;
    vec3 dk = y > k ? g * ((k + (top - k) * (1.0 - exp(-(y - k) / (top - k)))) / y) : g;
    return dk * min(1.0, 0.64 / max(max(dk.r, max(dk.g, dk.b)), 0.001)); // a pure red or blue is bright to the eye at low luminance
}
// the rim's lens: how far inward the sample comes from (t: 0 at the edge, 1 where the face is flat). Steeper than one px per px
// at the very edge, so what is behind folds back along the rim as it does in thick glass
vec2 bend(vec2 n, float t, float amp) {
    return -n * amp * pow(1.0 - t, 3.0);
}
// the card's own material at q, from an already bent sample g
vec3 body(vec3 g, vec2 q, float t) {
    // clear at the rim, an even blur over the face
    vec3 far = farAt(q);
    float veil = min(2.0 - 2.0 * u_clear, 1.0), shade = 2.0 - 2.0 * u_clear;
    g = mix(g, far, mix(0.36 * smoothstep(0.15, 0.8, t), 0.9, u_deep) * veil);
    // only a touch more colour than what is behind: a stronger boost clips channels and turns skin and brown to magenta
    g = clamp(mix(vec3(lum(g)), g, 1.08), 0.0, 1.0);
    g = mix(g, vec3(0.07, 0.07, 0.09), (0.08 + 0.22 * u_deep) * shade);
    return tone(g, 0.38);
}
// the lit hairline and soft lip along an edge
vec3 edge(vec3 g, float d, vec2 n, vec3 env, float child) {
    float bright = smoothstep(0.40, 0.85, lum(env));
    float d1 = dot(n, vec2(-0.55, -0.835));
    float key = pow(max(d1, 0.0), 2.0), back = pow(max(-d1, 0.0), 3.0);
    float line = 1.0 - smoothstep(0.5, 1.6, -d);
    float hair = (mix(0.12, 0.06, bright) + 0.56 * key + 0.40 * back) * mix(1.0, 0.7, child);
    vec3 lit = mix(vec3(1.0), clamp(env * 1.9, 0.0, 1.0), 0.35);
    g = mix(g, lit, clamp(line * hair, 0.0, 1.0));
    return mix(g, lit, (1.0 - smoothstep(0.0, mix(6.0, 4.0, child), -d)) * mix(1.0, 0.7, child) * (0.07 + 0.22 * key + 0.12 * back));
}`;

export const CODE = `
vec2 p = u_org + cogl_tex_coord0_in.xy / u_max0 * vec2(u_w, u_h);
float d = pillScene(p);
vec2 n = vec2(pillScene(p + vec2(1.0, 0.0)) - pillScene(p - vec2(1.0, 0.0)), pillScene(p + vec2(0.0, 1.0)) - pillScene(p - vec2(0.0, 1.0))) * 0.5;
float gl = length(n);
n = gl > 0.0001 ? n / gl : vec2(0.0, -1.0);
if (u_goo > 0.5) d /= max(gl, 0.2); // a neck between two shapes is not a true distance
float cover = clamp(0.5 - d / u_px, 0.0, 1.0);
vec3 env = softAt(p + n * max(9.0 - d, 3.0));
float bright = smoothstep(0.40, 0.85, lum(env));
// outside: shadow and a ring only next to bright content, as black with that much alpha
float shade = 0.30 - 0.14 * bright;
float sh = 0.0;
if (u_shadow > 0.01) sh = u_shadow * shade * mix(0.5, 1.0, bright) * (1.0 - smoothstep(-12.0, 30.0, pillScene(p - vec2(0.0, 8.0))));
float ring = (1.0 - smoothstep(0.2, 1.6, d)) * 0.20 * bright;
float dark = 1.0 - (1.0 - sh) * (1.0 - ring);
vec3 g = vec3(0.0);
if (cover > 0.0) {
    float half_ = max(min(u_rect.z, u_rect.w), 1.0);
    float t = clamp(-d / min(48.0, half_), 0.0, 1.0), u = 1.0 - t;
    vec2 off = bend(n, clamp(-d / min(24.0, half_), 0.0, 1.0), min(24.0, half_ * 0.8)) * 2.0 * u_refract;
    g = vec3(softAt(p + off * 1.04).r, softAt(p + off).g, softAt(p + off * 0.96).b);
    // above 50 % transparency the face clears from frosted to sharp
    g = mix(g, vec3(sharpAt(p + off * 1.04).r, sharpAt(p + off).g, sharpAt(p + off * 0.96).b), max(u * 0.85, 2.0 * u_clear - 1.0));
    g = body(g, p + off, t);
    // Thin glass (the top bar, the docks, the island at rest) is a lens, not a frosted card: only lightly blurred, sharp at the
    // rim, which bends hard, under a 29 % tint
    float slim = (1.0 - smoothstep(17.0, 36.0, u_rect.w)) * (1.0 - u_flat); // u_flat: a small widget elsewhere
    float lens = max(slim, u_lens);
    if (lens > 0.0) {
        float bevel = min(mix(26.0, 14.0, u_bar), half_);
        float lt = clamp(-d / bevel, 0.0, 1.0), lu = 1.0 - lt;
        vec2 lo = bend(n, lt, bevel * 1.1) * 2.0 * u_refract;
        vec3 clear = vec3(sharpAt(p + lo * 1.05).r, sharpAt(p + lo).g, sharpAt(p + lo * 0.95).b);
        clear = mix(softAt(p + lo), clear, lu * lu * 0.75);
        clear = clamp(mix(vec3(lum(clear)), clear, 1.15), 0.0, 1.0);
        g = mix(g, mix(clear, vec3(0.0), min(0.29 * (2.0 - 2.0 * u_clear), 1.0)), lens);
    }
    g = min(mix(edge(g, d, n, env, 0.0), g, u_bar), 1.0); // the top bar has no lit edge along its foot
}
vec4 full = vec4(g * cover, cover + (1.0 - cover) * dark);
if (u_outline > 0.004) full = mix(full, outline(d, cover), u_outline);
cogl_color_out = full * cogl_color_in.a;`;
