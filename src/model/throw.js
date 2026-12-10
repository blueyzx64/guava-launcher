// SPDX-License-Identifier: GPL-3.0-or-later
/**
 * Throw to tile: the pointer's last samples ({x, y, t} ms, oldest first) at release. A fast, mostly sideways flick
 * picks a side; anything else null.
 */
export const THROW = Object.freeze({windowMs: 90, minSpeed: 1500, sideways: 1.6}); // px/s; |vx| at least 1.6 times |vy|

export function throwSide(samples) {
    const v = throwVelocity(samples);
    if (!v || Math.abs(v.vx) < THROW.minSpeed || Math.abs(v.vx) < THROW.sideways * Math.abs(v.vy)) return null;
    return v.vx < 0 ? 'left' : 'right';
}

/** The pointer's velocity {vx, vy} in px/s over the last samples, or null when there are too few. */
export function throwVelocity(samples) {
    if (samples.length < 2) return null;
    const last = samples[samples.length - 1];
    const first = samples.find(s => last.t - s.t <= THROW.windowMs) ?? samples[0];
    const ms = last.t - first.t;
    if (ms < 12) return null;
    return {vx: (last.x - first.x) * 1000 / ms, vy: (last.y - first.y) * 1000 / ms};
}
