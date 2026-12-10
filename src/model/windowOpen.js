/**
 * A window opening out of a point, pure. The window is streamed in from the top down: each row leaves the point a little after the
 * row above it and travels a little faster, so the top settles first and the bottom catches up. A row starts small at the point,
 * leaning back (rows nearer the top are narrower, as if further away), and eases slow-then-fast into its own place.
 * Coordinates are 0..1 in the window's box.
 */
export const OPEN = Object.freeze({
    stagger: 0.4, // the bottom row starts this share of the time after the top row
    size: 0.2, // the window's size at the point
    lean: 0.35, // how much narrower the top row is than the bottom one at the start
    fade: 0.25, // the window is opaque by this share of the time
});

const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const mix = (a, b, t) => a + (b - a) * t;
const inOut = t => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);

/** How far row `ty` is at time `t` (0..1): late and quick the lower it is. */
export function rowProgress(ty, t) {
    const start = OPEN.stagger * ty;
    return inOut(clamp01((t - start) / (1 - start)));
}

/** Where the window's point (tx, ty) is drawn at time `t`, opening out of (sx, sy). */
export function openPoint(sx, sy, tx, ty, t) {
    const e = rowProgress(ty, t);
    const half = mix(OPEN.size * (1 - OPEN.lean * (1 - ty)) / 2, 0.5, e);
    return {x: mix(sx, 0.5, e) + (tx - 0.5) * 2 * half, y: mix(sy + (ty - sy) * OPEN.size, ty, e)};
}
