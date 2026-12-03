/**
 * CSS-style cubic-bezier easing for the few motions that are curves, not springs: the fold's ease-in tuck and the
 * fold of the cards behind. Input and output are 0..1.
 */

/** @param {number} x1 @param {number} y1 @param {number} x2 @param {number} y2 control points as in CSS */
export function cubicBezier(x1, y1, x2, y2) {
    const ax = 3 * x1 - 3 * x2 + 1, bx = 3 * x2 - 6 * x1, cx = 3 * x1;
    const ay = 3 * y1 - 3 * y2 + 1, by = 3 * y2 - 6 * y1, cy = 3 * y1;
    const X = t => ((ax * t + bx) * t + cx) * t;
    const Y = t => ((ay * t + by) * t + cy) * t;
    const dX = t => (3 * ax * t + 2 * bx) * t + cx;
    return x => {
        if (x <= 0) return 0;
        if (x >= 1) return 1;
        let t = x;
        for (let i = 0; i < 8; i++) { // Newton, then bisection when the slope is flat
            const err = X(t) - x;
            if (Math.abs(err) < 1e-6) return Y(t);
            const d = dX(t);
            if (Math.abs(d) < 1e-6) break;
            t -= err / d;
        }
        let lo = 0, hi = 1;
        t = x;
        for (let i = 0; i < 24; i++) {
            const v = X(t);
            if (Math.abs(v - x) < 1e-6) break;
            if (v < x) lo = t; else hi = t;
            t = (lo + hi) / 2;
        }
        return Y(t);
    };
}

export const EASE = {
    standard: cubicBezier(0.4, 0, 0.2, 1), // cards behind fold into the front one
    in: cubicBezier(0.5, 0, 0.75, 0), // the front card tucks away under the pill
};
