/**
 * The magic lamp (genie) geometry, pure. A window `W` {x, y, w, h} flows into a target `T` (a dock slot below it, or the pill above
 * it) in two overlapping phases (after the genie as Bartosz Ciechanowski describes it in "Mesh Transforms", and the Compiz-alike magic
 * lamp's two-part timing, hermes83, GPL-3.0-or-later):
 *   bend  - the window's sides curve into a funnel: at each height the funnel's width runs from the window's (at its top edge) to the
 *           target's (at the target), along a smoothstep;
 *   slide - the window flows down the funnel and into the target: it
 *           enters at the target's near edge (a dock thumbnail's top, the pill's bottom) and its edges both end at the far edge (the
 *           thumbnail's bottom, the pill's top). Whatever has gone past the near edge is not drawn (`mouth`), so the window goes
 *           into the target and is gone inside it; coming back, it comes out of it the same way.
 * Rows take the funnel's width at their own height; across a row the content is spread evenly, so only rows need mesh resolution.
 * A target above the window (the pill) is the same flow, mirrored.
 */

export const GENIE = Object.freeze({
    bendEnd: 0.42, // the funnel has formed by this share of the time
    slideStart: 0.18, // the window starts down the funnel while it still forms (one motion, no hitch between the phases)
    minimizeMs: 760, // long enough to follow the window into the island
    restoreMs: 680,
    rows: 96, // mesh rows; the row across the target's near edge is squeezed, so they stay thin
});

const clamp01 = x => (x < 0 ? 0 : x > 1 ? 1 : x);
const smoothstep = (a, b, x) => { const t = clamp01((x - a) / (b - a || 1)); return t * t * (3 - 2 * t); };
const inOutCubic = t => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
const mix = (a, b, t) => a + (b - a) * t;

/** Bend and slide amounts at progress `p` (0 = the window, 1 = in the target). */
export function phases(p) {
    const bend = inOutCubic(clamp01(p / GENIE.bendEnd));
    const slide = inOutCubic(clamp01((p - GENIE.slideStart) / (1 - GENIE.slideStart)));
    return {bend, slide};
}

/** Whether the target is above the window (the flow goes up). */
export const upward = (W, T) => T.y + T.h / 2 < W.y + W.h / 2;

function down(W, T, tx, ty, bend, slide) {
    // Where the row is now: both of the window's edges travel to the target's far edge, through its near edge
    const far = T.y + T.h;
    const top = mix(W.y, far, slide), bottom = mix(W.y + W.h, far, slide);
    const y = mix(top, bottom, ty);
    // The funnel at that height: the window's width above, the target's at the target and below
    const s = smoothstep(W.y, T.y, y) * bend;
    const left = mix(W.x, T.x, s), right = mix(W.x + W.w, T.x + T.w, s);
    return {x: mix(left, right, tx), y};
}

/**
 * The stage position of the window's point (tx, ty) (0..1 across and down) at progress `p`.
 * @param {{x, y, w, h}} W the window @param {{x, y, w, h}} T the target
 */
export function geniePoint(W, T, tx, ty, p) {
    const {bend, slide} = phases(p);
    if (!upward(W, T)) return down(W, T, tx, ty, bend, slide);
    // Mirrored: flip both rectangles over y = 0, flow down, flip back
    const flip = r => ({x: r.x, y: -(r.y + r.h), w: r.w, h: r.h});
    const q = down(flip(W), flip(T), tx, 1 - ty, bend, slide);
    return {x: q.x, y: -q.y};
}

/**
 * The target's near edge, where the window goes in: what is past it is inside the target and not drawn. Returns the stage band that
 * is drawn, {y0, y1} (one side open), at progress `p`. A window that already reaches past the near edge (a maximised one under the
 * island) is drawn whole at the start and the band closes in on the near edge as it slides.
 */
export function mouth(W, T, p = 1) {
    const {slide} = phases(p);
    if (upward(W, T)) { const e = T.y + T.h; return {y0: mix(Math.min(W.y, e), e, slide), y1: Infinity}; }
    return {y0: -Infinity, y1: mix(Math.max(W.y + W.h, T.y), T.y, slide)};
}
