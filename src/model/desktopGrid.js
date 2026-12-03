/**
 * The hidden-windows card (show desktop): up to four windows in a 2 x 2 grid, every further one stacked under the fourth (offset up
 * and scaled down a little, like the notification stack), so the grid never grows. Pure; rects are in the grid's own pixels.
 */
// A 480 card (18 px sides): 12 px between the tiles, each picture 6 px inside its tile
export const DESK = Object.freeze({card: 480, w: 444, h: 292, gap: 12, inset: 6, cols: 2, stackStep: 6, stackScale: 0.05, stackShown: 3, radius: 8});

/**
 * @param {number} n windows, front (most recent) first
 * @returns {{x:number, y:number, w:number, h:number, s:number, z:number}[]} each window's box: cell rect, scale about its centre and
 *   paint order (higher on top); windows past the 3rd share the 4th cell, those past stackShown are under the others and hidden (s 0)
 */
export function desktopGrid(n) {
    const cw = (DESK.w - DESK.gap) / DESK.cols, ch = (DESK.h - DESK.gap) / 2;
    const cell = i => ({x: (i % DESK.cols) * (cw + DESK.gap), y: Math.floor(i / DESK.cols) * (ch + DESK.gap), w: cw, h: ch});
    const out = [];
    for (let i = 0; i < n; i++) {
        if (i < 3 || n === 4) { out.push({...cell(i), s: 1, z: 100}); continue; }
        const k = i - 3; // depth in the stack on the 4th cell: 0 on top
        const c = cell(3);
        out.push(k < DESK.stackShown ? {...c, y: c.y - k * DESK.stackStep, s: 1 - k * DESK.stackScale, z: 100 - k} : {...c, s: 0, z: 0});
    }
    return out;
}

/** The window's picture fitted into a box (letterboxed, centred). */
export function fitInto(box, ww, wh) {
    const k = Math.min(box.w / Math.max(1, ww), box.h / Math.max(1, wh));
    const w = ww * k, h = wh * k;
    return {x: box.x + (box.w - w) / 2, y: box.y + (box.h - h) / 2, w, h};
}
