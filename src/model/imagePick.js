// The picture colour picker: a picture in a card of the island, zoomed with the wheel and moved by dragging, a
// loupe under the pointer; a click copies the colour under it. Pure geometry here, the card is ui/imagePick.js.

export const PICK = Object.freeze({
    maxW: 664, // the picture's box at most (the island's widest, 700, less the card's padding), so the menu row never moves
    maxH: 420,
    minW: 324,
    padX: 18, padY: 16, head: 40, // the card's padding and its header (32 + 8)
    loupe: 11, cell: 10, // cells across the loupe, px per cell
    zoomMax: 12, step: 1.25, // the wheel's zoom range and step
    drag: 4, // px of pointer travel that make a press a drag, not a pick
});

/** The picture's box (its aspect kept) and the card around it. */
export function pickSize(iw, ih) {
    const k = Math.min(PICK.maxW / Math.max(1, iw), PICK.maxH / Math.max(1, ih), 1);
    const w = Math.max(1, Math.round(iw * k)), h = Math.max(1, Math.round(ih * k));
    return {imgW: w, imgH: h, w: Math.max(PICK.minW, w) + 2 * PICK.padX, h: h + 2 * PICK.padY + PICK.head};
}

/**
 * The view after zooming to `zoom` about the box point (px, py), the picture kept covering the box.
 * @param {{zoom:number, ox:number, oy:number}} v zoom 1 = fitted; ox, oy: the picture's offset in the box (<= 0)
 */
export function zoomAt(v, zoom, px, py, boxW, boxH) {
    const z = Math.min(PICK.zoomMax, Math.max(1, zoom));
    const r = z / v.zoom;
    return clampView({zoom: z, ox: px - (px - v.ox) * r, oy: py - (py - v.oy) * r}, boxW, boxH);
}

/** The offset kept so the picture (boxW * zoom wide) always covers the box. */
export function clampView(v, boxW, boxH) {
    const cl = (o, size) => Math.min(0, Math.max(size - size * v.zoom, o));
    return {zoom: v.zoom, ox: cl(v.ox, boxW), oy: cl(v.oy, boxH)};
}

/** The picture's pixel under the box point (px, py), clamped into it. */
export function pixelAt(v, px, py, boxW, boxH, iw, ih) {
    const x = Math.floor((px - v.ox) / (boxW * v.zoom) * iw), y = Math.floor((py - v.oy) / (boxH * v.zoom) * ih);
    return [Math.min(iw - 1, Math.max(0, x)), Math.min(ih - 1, Math.max(0, y))];
}
