// SPDX-License-Identifier: GPL-3.0-or-later
// Shake the pointer to find it: the shake detector and the Xcursor reader.

export const SHAKE = Object.freeze({
    minStroke: 50,      // px a stroke must travel before its reversal counts
    minSpeed: 0.6,      // px/ms over the stroke (a deliberate flick, not a slow drift)
    reversals: 3,       // reversals inside `window` that make a shake
    window: 800,        // ms
    hold: 350,          // ms the pointer stays big after the last qualifying reversal
    maxGap: 120,        // ms without motion that ends the current stroke
});

export const SHAKE_SCALE = 4;       // how much bigger the pointer gets
export const RING = 8;

/** Back-and-forth horizontal strokes, fast and long enough, a few times in a short while. */
export class ShakeDetector {
    constructor(opts = SHAKE) {
        this._o = { ...SHAKE, ...opts };
        this._times = new Float64Array(RING);
        this.reset();
    }

    reset() {
        this._n = 0;
        this._head = 0;
        this._lastX = NaN;
        this._lastT = 0;
        this._dir = 0;
        this._startX = 0;
        this._startT = 0;
        this._lastShake = -Infinity;
    }

    _push(t) {
        this._times[this._head] = t;
        this._head = (this._head + 1) % RING;
        if (this._n < RING)
            this._n++;
    }

    _recent(t) {
        let c = 0;
        for (let i = 0; i < this._n; i++) {
            if (t - this._times[i] <= this._o.window)
                c++;
        }
        return c;
    }

    /**
     * @param {number} x
     * @param {number} _y unused (only side-to-side shakes count)
     * @param {number} t ms, monotonic
     * @param {boolean} [blocked] see isBlocked(): never shakes, and the history is dropped
     * @returns {boolean} the pointer should be big now
     */
    update(x, _y, t, blocked = false) {
        const o = this._o;
        if (blocked) {
            // A drag's motion must not count: forget it, so the next sample starts a fresh stroke
            this.reset();
            return false;
        }
        if (Number.isNaN(this._lastX) || t - this._lastT > o.maxGap) {
            this._lastX = x;
            this._lastT = t;
            this._dir = 0;
            this._startX = x;
            this._startT = t;
            return this.shaking(t);
        }
        const dx = x - this._lastX;
        const dir = dx > 0 ? 1 : dx < 0 ? -1 : 0;
        if (dir !== 0 && this._dir !== 0 && dir !== this._dir) {
            const length = Math.abs(this._lastX - this._startX);
            const time = Math.max(1, this._lastT - this._startT);
            if (length >= o.minStroke && length / time >= o.minSpeed) {
                this._push(this._lastT);
                if (this._recent(t) >= o.reversals)
                    this._lastShake = t;
            } else {
                this._n = 0;
                this._head = 0;
            }
            this._startX = this._lastX;
            this._startT = this._lastT;
        }
        if (dir !== 0)
            this._dir = dir;
        this._lastX = x;
        this._lastT = t;
        return this.shaking(t);
    }

    /** @returns {boolean} still inside the hold after the last shake */
    shaking(t) {
        return t - this._lastShake <= this._o.hold;
    }
}

/** How long after a click or touch a shake still counts as part of that interaction. */
export const PRESS_GRACE_MS = 600;

/**
 * Whether the pointer is busy with something else (a drag, a grab op, a click or touch just now, the overview or a modal):
 * shaking and hiding both stand aside then.
 * @param {{buttons?: boolean, grabbed?: boolean, grabOp?: boolean, sincePressMs?: number,
 *   overview?: boolean, modalCount?: number}} s
 */
export function isBlocked({
    buttons = false, grabbed = false, grabOp = false, sincePressMs = Infinity, overview = false, modalCount = 0,
} = {}) {
    return !!(buttons || grabbed || grabOp || sincePressMs < PRESS_GRACE_MS || overview || modalCount > 0);
}

const XCUR_MAGIC = 0x72756358;      // "Xcur"
const XCUR_IMAGE = 0xfffd0002;

/**
 * The best image of an Xcursor file for a wanted size: the smallest nominal size at least `want` (only ever scaled down),
 * else the largest.
 *
 * @param {Uint8Array} bytes
 * @param {number} want pixels
 * @returns {?{width: number, height: number, xhot: number, yhot: number, nominal: number,
 *   pixels: Uint8Array}} premultiplied BGRA bytes (Xcursor's ARGB, little endian), or null
 */
export function pickXcursorImage(bytes, want) {
    if (bytes.length < 16)
        return null;
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (v.getUint32(0, true) !== XCUR_MAGIC)
        return null;
    const headerSize = v.getUint32(4, true);
    const ntoc = v.getUint32(12, true);
    let best = null;
    for (let i = 0; i < ntoc; i++) {
        const entry = headerSize + i * 12;
        if (entry + 12 > bytes.length)
            return null;
        if (v.getUint32(entry, true) !== XCUR_IMAGE)
            continue;
        const nominal = v.getUint32(entry + 4, true);
        const fits = nominal >= want;
        const bestFits = best && best.nominal >= want;
        const better = !best || (fits && !bestFits) ||
            (fits && bestFits && nominal < best.nominal) || (!fits && !bestFits && nominal > best.nominal);
        if (better)
            best = { nominal, pos: v.getUint32(entry + 8, true) };
    }
    if (!best || best.pos + 36 > bytes.length)
        return null;
    const pos = best.pos;
    const width = v.getUint32(pos + 16, true);
    const height = v.getUint32(pos + 20, true);
    const start = pos + v.getUint32(pos, true);
    const end = start + width * height * 4;
    if (!width || !height || end > bytes.length)
        return null;
    return {
        width, height, nominal: best.nominal,
        xhot: v.getUint32(pos + 24, true), yhot: v.getUint32(pos + 28, true),
        pixels: bytes.slice(start, end),
    };
}
