import {clamp} from './math.js';

/**
 * Screen ruler logic. Wayland clients cannot be inspected, so edges come from a
 * screenshot: scan outward from the cursor until the colour changes. Pure; the Shell side supplies
 * `getPixel(x, y) -> [r, g, b]` for a monitor-sized image. All coordinates are monitor-relative px,
 * and every edge is a boundary line between pixels (so a region 10..20 inclusive is left 10, right 21).
 */
export const MODES = Object.freeze(['spacing', 'bounds', 'horizontal', 'vertical']);
/** Largest per-channel difference between two neighbouring pixels still counted as the same colour. */
// Low enough for the 1 px borders of dark UI (about 7-10 % white on black); neighbours are compared, so gradients still pass
const DEFAULT_TOLERANCE = 5;
const FALLBACK_MM_PER_PX = 25.4 / 96;

const differs = (a, b, tol) => Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2])) > tol;

/**
 * Nearest edge in each direction from (x, y). A step between two neighbouring pixels that differs by
 * more than `tolerance` is an edge (comparing neighbours, not the start pixel, so gradients pass).
 * The image border counts as an edge.
 * @returns {{left:number, right:number, top:number, bottom:number}}
 */
export function findEdges(getPixel, width, height, x, y, tolerance = DEFAULT_TOLERANCE) {
    x = clamp(Math.floor(x), 0, width - 1);
    y = clamp(Math.floor(y), 0, height - 1);
    const scan = (dx, dy, limit, start) => {
        let prev = getPixel(x, y);
        for (let i = start + (dx || dy); i >= 0 && i < limit; i += dx || dy) {
            const p = dx ? getPixel(i, y) : getPixel(x, i);
            if (differs(prev, p, tolerance)) return i;
            prev = p;
        }
        return null;
    };
    const l = scan(-1, 0, width, x), r = scan(1, 0, width, x), t = scan(0, -1, height, y), b = scan(0, 1, height, y);
    return {left: l === null ? 0 : l + 1, right: r === null ? width : r, top: t === null ? 0 : t + 1, bottom: b === null ? height : b};
}

/**
 * Only what windows draw counts (the wallpaper is not a layout): outside every rect the screen reads as
 * one flat colour, so edges are window content, window borders and the screen border. `rects` are {x, y, w, h} in the same px.
 */
export function windowsOnly(getPixel, rects, flat = [0, 0, 0]) {
    return (x, y) => (rects.some(r => x >= r.x && x < r.x + r.w && y >= r.y && y < r.y + r.h) ? getPixel(x, y) : flat);
}

/** Width and height a measurement reports; a line mode has only one dimension (the other is null). */
function measurementSize(m) {
    return {
        w: m.mode === 'vertical' ? null : m.x2 - m.x1,
        h: m.mode === 'horizontal' ? null : m.y2 - m.y1,
    };
}

/** '373 x 92 px (55.51 x 13.69 mm)'; a null side is left out ('373 px (55.51 mm)'). */
export function formatMeasurement(wPx, hPx, mmPerPx) {
    const mm = n => (n * mmPerPx).toFixed(2);
    const sides = [wPx, hPx].filter(n => n !== null);
    return `${sides.join(' x ')} px (${sides.map(mm).join(' x ')} mm)`;
}

export const measurementText = (m, mmPerPx) => {
    const {w, h} = measurementSize(m);
    return formatMeasurement(w, h, mmPerPx);
};

/** Millimetres per pixel from a monitor's physical width; 96 DPI when the size is unknown. */
export function mmPerPx(widthMm, widthPx) {
    return widthMm > 0 && widthPx > 0 ? widthMm / widthPx : FALLBACK_MM_PER_PX;
}

/**
 * Physical width in mm from raw EDID bytes: the first detailed timing descriptor is exact to the
 * millimetre, the base block's centimetre fields are the fallback. 0 when the data is unusable.
 */
export function edidWidthMm(edid) {
    if (!edid || edid.length < 128) return 0;
    const dtd = edid[54] || edid[55] ? edid[66] | ((edid[68] & 0xf0) << 4) : 0;
    return dtd || edid[21] * 10;
}

const inside = (m, x, y) => x >= m.x1 && x <= m.x2 && y >= m.y1 && y <= m.y2;

/**
 * One ruler session on one screenshot: the mode, the live measurement under the pointer (`preview`) and, in bounds mode, the
 * dragged box (`placed`). Line modes are never sticky: a click only reads the values at that point, to be
 * copied, and the lines keep following the pointer. Feed it pointer events (hover, press, drag, release).
 */
export class RulerState {
    constructor({getPixel, width, height, tolerance = DEFAULT_TOLERANCE}) {
        this._px = getPixel;
        this.width = width;
        this.height = height;
        this._tol = tolerance;
        this.mode = 'spacing';
        this.placed = null;
        this.preview = null;
        this.held = false;
        this._drag = null;
    }

    /** What the overlay draws: the placed measurement, else the live preview. */
    get shown() { return this.placed ?? this.preview; }

    /** Switching mode drops the measurement. */
    setMode(mode) {
        if (!MODES.includes(mode)) throw new RangeError(`unknown ruler mode: ${mode}`);
        if (mode === this.mode) return false;
        this.mode = mode;
        this.placed = null;
        this.preview = null;
        this.held = false;
        this._drag = null;
        return true;
    }

    /** Esc: drops the measurement; false when there was none (the caller then exits). */
    clear() {
        const had = this.placed !== null;
        this.placed = null;
        this._drag = null;
        this.held = false;
        return had;
    }

    hover(x, y) {
        if (this.held) return;
        this.preview = this.mode !== 'bounds' ? this._measure(x, y) : null;
    }

    /** A line mode returns the measurement at the point (the caller copies it) and stays live; bounds starts a drag (null). */
    press(x, y) {
        if (this.mode !== 'bounds') { this.preview = this._measure(x, y); return this.preview; }
        this.held = true;
        this.preview = null;
        const p = this._point(x, y);
        if (this.placed && inside(this.placed, p.x, p.y)) this._drag = {move: true, from: p, box: this.placed};
        else { this._drag = {move: false, from: p}; this.placed = this._box(p, p, p); }
        return null;
    }

    drag(x, y) {
        if (!this.held) return;
        const p = this._point(x, y), d = this._drag, b = d.box;
        if (!d.move) { this.placed = this._box(d.from, p, p); return; }
        const dx = clamp(p.x - d.from.x, -b.x1, this.width - b.x2), dy = clamp(p.y - d.from.y, -b.y1, this.height - b.y2);
        this.placed = {...b, x1: b.x1 + dx, x2: b.x2 + dx, y1: b.y1 + dy, y2: b.y2 + dy, cx: p.x, cy: p.y};
    }

    release() {
        this.held = false;
        this._drag = null;
        if (this.placed && (this.placed.x1 === this.placed.x2 || this.placed.y1 === this.placed.y2)) this.placed = null;
        return this.placed; // the box to copy, if one was drawn
    }

    _point(x, y) { return {x: clamp(Math.round(x), 0, this.width), y: clamp(Math.round(y), 0, this.height)}; }

    _box(a, b, cursor) {
        return {mode: 'bounds', x1: Math.min(a.x, b.x), x2: Math.max(a.x, b.x), y1: Math.min(a.y, b.y), y2: Math.max(a.y, b.y), cx: cursor.x, cy: cursor.y};
    }

    _measure(x, y) {
        const e = findEdges(this._px, this.width, this.height, x, y, this._tol);
        const cx = clamp(Math.floor(x), 0, this.width - 1), cy = clamp(Math.floor(y), 0, this.height - 1);
        const m = {mode: this.mode, x1: e.left, x2: e.right, y1: e.top, y2: e.bottom, cx, cy};
        if (this.mode === 'horizontal') { m.y1 = cy; m.y2 = cy; }
        if (this.mode === 'vertical') { m.x1 = cx; m.x2 = cx; }
        return m;
    }
}
