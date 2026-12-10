import {ORBS} from './icons.js';
import {formatClock, TOOLS} from './activities.js';
import {panelSize} from './panelSize.js';
import {PILL} from './pillTokens.js';
import {clamp01, smooth} from './math.js';

/** Pure rules for the activity bubbles, the Caps Lock circle and the bubble -> card morph. Positions are offsets from the pill's rest centre. */
const B = PILL.bubble;
const C = PILL.caps;

/** Which activity sits in which orb: the first background one on the right (it carries +N), the second on the left. */
export function orbSlots({left = null, right = null, more = 0} = {}) {
    return {r: left, l: right, more};
}

/**
 * Where the springs head. `w` is the pill's target width; `show` is false while a peek, card or fullscreen app owns the top.
 * Left of the pill: the Caps circle, the show-desktop circle, then the left orb.
 */
export function bubbleTargets({w, show, hasR, hasL, caps, desk = false}) {
    const half = w / 2, hidden = Math.max(0, half - B.tuck), out = half + B.out;
    const r = show && hasR, l = show && hasL, d = show && desk;
    const push = (caps ? C.pushOut : 0) + (d ? C.pushOut : 0);
    return {
        b1x: r ? out : hidden, b1s: r ? PILL.orb.size : 0,
        b2x: l ? -(out + push) : -hidden, b2s: l ? PILL.orb.size : 0,
        cap: caps ? C.size : 0,
        dsk: d ? C.size : 0,
    };
}

/** The goo neck between the pill and an orb: full strength up to a 14 px gap, gone past 26 (snapping). */
export const gooK = gap => PILL.goo.k * (1 - smooth(PILL.goo.snapMin, PILL.goo.snapMax, gap));
export const capsK = gap => PILL.goo.k * (1 - smooth(C.gooMin, C.gooMax, gap));

/**
 * @param {{b1x,b1s,b2x,b2s,cap,dx}} v spring values  @param {{w:number, h:number, top:number}} pill the pill as drawn (w includes hover scale)
 * @param {number} cx the pill's rest centre x (surface pixels)
 * @returns {{orbR, orbL, caps, glyphR, glyphL, glyphCaps}} orb/caps are shader entries {x, y, r, k} or null; glyphs {x, y, s, o} (centre, scale, opacity 0..1)
 */
export function bubbleFrame(v, pill, cx) {
    const by = pill.top + PILL.orb.size / 2;
    const pcx = cx + v.dx; // the shape's centre
    const edgeR = v.dx + pill.w / 2, edgeL = v.dx - pill.w / 2;
    const orb = (bx, bs, gap) => {
        const k = gooK(gap);
        return {
            shape: bs > 0.5 ? {x: cx + bx, y: by, r: bs / 2, k} : null,
            glyph: {x: cx + bx, y: by, s: Math.max(0.01, bs / PILL.orb.size), o: smooth(B.fadeMin, B.fadeMax, gap)},
        };
    };
    const R = orb(v.b1x, v.b1s, v.b1x - v.b1s / 2 - edgeR);
    const L = orb(v.b2x, v.b2s, edgeL - (v.b2x + v.b2s / 2));
    const cf = clamp01(v.cap / C.size), df = clamp01((v.dsk ?? 0) / C.size);
    const capX = pcx - pill.w / 2 + C.size / 2 - C.pushOut * cf, capY = pill.top + Math.min(pill.h, C.size) / 2;
    const capGap = (pcx - pill.w / 2) - (capX + v.cap / 2);
    // The desktop circle comes out past the Caps circle (or the pill's edge) the same way the Caps circle leaves the pill
    const dskX = capX - C.pushOut * df, inner = cf > 0.5 ? capX - v.cap / 2 : pcx - pill.w / 2;
    const dskGap = inner - (dskX + (v.dsk ?? 0) / 2);
    return {
        orbR: R.shape, orbL: L.shape, glyphR: R.glyph, glyphL: L.glyph,
        caps: v.cap > 0.5 ? {x: capX, y: capY, r: v.cap / 2, k: capsK(capGap)} : null,
        glyphCaps: {x: capX, y: capY, s: Math.max(0.01, v.cap / C.size), o: smooth(10, C.size, v.cap)},
        desk: v.dsk > 0.5 ? {x: dskX, y: capY, r: v.dsk / 2, k: capsK(dskGap)} : null,
        glyphDesk: {x: dskX, y: capY, s: Math.max(0.01, (v.dsk ?? 0) / C.size), o: smooth(10, C.size, v.dsk ?? 0)},
    };
}

/**
 * The bubble's shape becomes the card: the content scales with the shape from its top centre and fades in once the shape is
 * 45-90 % grown; the old pill (the ghost) heads for the shape's middle as it shrinks.
 * @param {{w,h,dx,top,gw,gh}} v  @param {{w,h}} card the card's own size  @param {number} gw0 the ghost's width when the morph began
 * @param {number} cx the pill's rest centre x  @param {number} cy the shape's current centre y (for the ghost's way)
 */
export function morphFrame(v, card, gw0, cx, cy) {
    const s = Math.min(1, v.w / card.w, v.h / card.h);
    const gf = gw0 > 0 ? Math.min(1, v.gw / gw0) : 0;
    const gx = cx + v.dx * (1 - gf), gy = cy + (v.top + PILL.orb.size / 2 - cy) * gf;
    return {
        scale: Math.max(0.05, s), opacity: smooth(PILL.morph.contentFrom, PILL.morph.contentTo, s),
        ghost: v.gw > 0.5 ? {x: gx, y: gy, hw: v.gw / 2, hh: v.gh / 2} : null,
    };
}

/** The glyph fades out of the clicked orb as the shape grows past it. */
export const orbMelt = w => 1 - smooth(26, 64, w);

export function orbLook(kind, data = {}) {
    const o = ORBS[kind];
    if (kind === 'timer' || kind === 'power') return {kind, label: o.label, text: kind === 'power' ? String(data.remaining ?? 0) : formatClock(data.remaining ?? 0), glyph: null, color: kind === 'power' ? '#ff6b5e' : '#ffb35c'};
    const colors = {media: '#ff6b5e', nav: '#30d158', downloads: '#5ab0ff', rec: '#ff453a', ruler: '#14b8c4', ocr: '#f472b6', desktop: '#f4f6f8'};
    return {kind, label: o.label, text: '', glyph: o.icon, color: colors[kind] ?? '#f4f6f8'};
}

/** A running tool's orb switches it off; an activity's orb opens its card. */
export const orbAction = kind => (TOOLS.includes(kind) ? 'stop' : 'card');

export const CARD_STATE = Object.freeze({media: 'mediaCard', nav: 'navCard', timer: 'timerCard', downloads: 'downloadsCard', rec: 'recCard', desktop: 'desktopCard'});

/** The card an activity opens into. @param {{notice:boolean, downloads:number}} o what the downloads card lists */
export function cardSize(kind, o = {}) {
    return panelSize(CARD_STATE[kind], {notice: o.notice, downloads: o.downloads ?? 0, eta: o.eta});
}

export const moreText = more => (more > 0 ? `+${more}` : '');

export {smooth};
