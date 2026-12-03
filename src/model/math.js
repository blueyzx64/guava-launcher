/** Small numeric helpers shared by the models and the UI. */

export const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

/** Into 0..1; anything that is not a finite number is 0. */
export const clamp01 = x => (Number.isFinite(x) ? clamp(x, 0, 1) : 0);

/** Smoothstep from a to b. */
export const smooth = (a, b, x) => { const t = clamp01((x - a) / (b - a)); return t * t * (3 - 2 * t); };
