// One signed-distance scene (pill, two orbs,
// Caps circle, ghost rect) joined with a polynomial smooth-min, anti-aliased edge, 1 px rim, look mix black -> glass.
// Positions are in actor pixels (the actor sits at the monitor's top edge). Orbs and Caps are (x, y, radius, k);
// radius 0 turns a shape off. u_fill is the island's colour: GNOME's search field at rest, its popover colour once it grows.
export const SCENE = `
uniform vec4 u_rect; uniform float u_r; uniform float u_scale;
uniform vec4 u_orbL; uniform vec4 u_orbR; uniform vec4 u_caps; uniform vec4 u_desk; uniform vec4 u_ghost;
float pillBox(vec2 p, vec2 b, float r) {
    vec2 q = abs(p) - b + r;
    return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float pillMin(float a, float b, float k) {
    if (k < 0.01) return min(a, b);
    float h = clamp(0.5 + 0.5 * (b - a) / k, 0.0, 1.0);
    return mix(b, a, h) - k * h * (1.0 - h);
}
float pillScene(vec2 p) {
    float d = pillBox(p - u_rect.xy, u_rect.zw * u_scale, u_r * u_scale);
    if (u_orbL.z > 0.5) d = pillMin(d, length(p - u_orbL.xy) - u_orbL.z, u_orbL.w);
    if (u_orbR.z > 0.5) d = pillMin(d, length(p - u_orbR.xy) - u_orbR.z, u_orbR.w);
    if (u_caps.z > 0.5) d = pillMin(d, length(p - u_caps.xy) - u_caps.z, u_caps.w);
    if (u_desk.z > 0.5) d = pillMin(d, length(p - u_desk.xy) - u_desk.z, u_desk.w);
    if (u_ghost.z > 0.5) d = pillMin(d, pillBox(p - u_ghost.xy, u_ghost.zw, min(16.0, min(u_ghost.z, u_ghost.w))), 6.0);
    return d;
}
// The outline look: clear inside, a light 1.5 px ring with a dark hairline outside it so it reads on bright and dark video
// alike, and the faintest wash inside behind the text
vec4 outline(float d, float cover) {
    float ring = 1.0 - smoothstep(0.55, 1.45, abs(d + 0.95));
    float dark = (1.0 - smoothstep(0.4, 1.4, abs(d - 0.6))) * 0.38;
    vec4 line = vec4(vec3(0.94) * ring * 0.85, ring * 0.85) + vec4(0.0, 0.0, 0.0, dark * (1.0 - ring));
    return line + vec4(0.0, 0.0, 0.0, 0.10 * cover) * (1.0 - line.a);
}`;

const DECL = `
uniform vec2 u_size; uniform vec3 u_fill; uniform float u_shadow; uniform float u_outline; uniform float u_goo;
${SCENE}`;
const MAIN = `
    float d = pillScene(p);
    // The smooth-min neck is not a true distance (its gradient drops below 1), so the 1.5 px edge band would spread and blur
    // there: near the edge the distance is divided by its gradient's length to keep the edge one pixel sharp everywhere
    vec2 n = vec2(0.0, -1.0);
    float da = d;
    if (u_goo > 0.5 && abs(d) < 23.0) { // only while a neck joins two shapes (a plain rounded box is a true distance)
        vec2 e = vec2(1.0, 0.0);
        vec2 g = 0.5 * vec2(pillScene(p + e.xy) - pillScene(p - e.xy), pillScene(p + e.yx) - pillScene(p - e.yx));
        float gl = length(g);
        if (gl > 1e-4) { n = g / gl; da = d / max(gl, 0.2); }
    }
    float a = 1.0 - smoothstep(-0.75 * u_px, 0.75 * u_px, da);
    // A soft shadow 8 px down under a tall pill (peeks, panels), 45 % at most
    float sh = 0.0;
    if (u_shadow > 0.01 && d > -1.0) sh = u_shadow * 0.45 * (1.0 - smoothstep(-6.0, 30.0, pillScene(p - vec2(0.0, 8.0))));
    float rim = (1.0 - smoothstep(0.0, 1.2, abs(da + 0.9))) * step(1.5, p.y);
    vec3 col = u_fill + vec3(rim * 0.05);
    vec4 full = vec4(col * a, a) + vec4(0.0, 0.0, 0.0, sh) * (1.0 - a);
    if (u_outline > 0.004) full = mix(full, outline(da, a), u_outline);
    cogl_color_out = full * cogl_color_in.a;
`;
export const PILL_SHAPE = Object.freeze({decl: DECL, code: MAIN});
