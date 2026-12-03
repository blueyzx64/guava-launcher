import {PILL} from './pillTokens.js';

/**
 * Half the width kept clear in the middle of the top bar: the widest the island gets there, the resting island
 * with every circle out (Caps, show desktop and an orb on the left; an orb with its +N on the right),
 * plus a margin. The bar's own items on either side never cross it.
 */
export function reserveHalf(margin = 8) {
    const half = PILL.size.idle.w / 2, B = PILL.bubble;
    const left = half + B.out + 2 * PILL.caps.pushOut + PILL.orb.size / 2;
    const right = half + B.out + PILL.orb.size / 2 + B.badge.outset;
    return Math.ceil(Math.max(left, right) + margin);
}

/**
 * The items of one side, outermost first, split into pages that fit `avail` px. All fit: one page and no arrow. Otherwise every page
 * leaves room for the arrow; an item wider than a page gets a page of its own.
 * @param {number[]} widths  @param {number} avail  @param {number} arrow  @returns {number[][]} item indices per page
 */
export function pages(widths, avail, arrow) {
    const all = widths.map((_, i) => i);
    if (widths.reduce((a, b) => a + b, 0) <= avail) return [all];
    const cap = Math.max(0, avail - arrow), out = [];
    let cur = [], used = 0;
    for (const i of all) {
        if (cur.length && used + widths[i] > cap) { out.push(cur); cur = []; used = 0; }
        cur.push(i);
        used += widths[i];
    }
    if (cur.length) out.push(cur);
    return out;
}
