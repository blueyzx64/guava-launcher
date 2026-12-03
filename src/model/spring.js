/**
 * A spring set by duration and bounce: mass 1, natural frequency ω = 2π / duration, damping ratio ζ = 1 − bounce for
 * bounce ≥ 0 and 1 / (1 + bounce) below 0. Closed form, so a frame drop changes nothing and a spring can be retargeted
 * mid-flight from its current value and velocity without a jump.
 */

/** @param {{duration:number, bounce?:number}} spec seconds; bounce in (-1, 1) @param {number} [slow] slow-down factor */
export function springParams({duration, bounce = 0}, slow = 1) {
    if (!(duration > 0)) throw new RangeError(`spring duration must be > 0: ${duration}`);
    if (!(bounce > -1 && bounce < 1)) throw new RangeError(`spring bounce must be in (-1, 1): ${bounce}`);
    const d = duration * slow;
    return {omega: 2 * Math.PI / d, zeta: bounce >= 0 ? 1 - bounce : 1 / (1 + bounce)};
}

/**
 * Value and velocity at time t (s) of a spring released at x0 with velocity v0, heading for target.
 * @returns {{x:number, v:number}}
 */
export function springAt({omega: w, zeta: z}, x0, v0, target, t) {
    if (t <= 0) return {x: x0, v: v0};
    const a = x0 - target;
    if (z < 1) {
        const wd = w * Math.sqrt(1 - z * z), k = z * w;
        const b = (v0 + k * a) / wd;
        const e = Math.exp(-k * t), c = Math.cos(wd * t), s = Math.sin(wd * t);
        return {x: target + e * (a * c + b * s), v: e * (v0 * c - (k * b + a * wd) * s)};
    }
    if (z === 1) {
        const e = Math.exp(-w * t), b = v0 + w * a;
        return {x: target + e * (a + b * t), v: e * (v0 - w * b * t)};
    }
    const q = w * Math.sqrt(z * z - 1), r1 = -z * w + q, r2 = -z * w - q;
    const c2 = (v0 - r1 * a) / (r2 - r1), c1 = a - c2;
    const e1 = Math.exp(r1 * t), e2 = Math.exp(r2 * t);
    return {x: target + c1 * e1 + c2 * e2, v: r1 * c1 * e1 + r2 * c2 * e2};
}

/** Overshoot of a unit step, as a fraction (0.011 = 1.1 %). */
export function overshoot({zeta}) {
    return zeta < 1 ? Math.exp(-Math.PI * zeta / Math.sqrt(1 - zeta * zeta)) : 0;
}

/**
 * Time (s) after which a unit step stays within eps of its target and moves slower than eps per second·ω.
 * Found by stepping at 1/240 s, which is finer than any refresh rate the Shell runs at.
 */
export function settleTime(p, eps = 0.001) {
    let quiet = 0;
    for (let t = 0; t < 60 / p.omega; t += 1 / 240) {
        const {x, v} = springAt(p, 0, 0, 1, t);
        if (Math.abs(x - 1) < eps && Math.abs(v) < eps * p.omega) {
            if (quiet === 0) quiet = t;
            if (t - quiet > 0.1) return quiet;
        } else {
            quiet = 0;
        }
    }
    return 60 / p.omega;
}
