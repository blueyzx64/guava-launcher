// SPDX-License-Identifier: GPL-3.0-or-later
/** Where windows go: the centred square a new window opens at, and the screen zones an app dragged out of the island tiles to. */

export const SQUARE_OF_HEIGHT = 0.7; // a new window's side, as a share of the work area's height
export const CENTRE_BAND = 0.18; // the middle strip that fills the screen, as a share of the monitor's width

/** A square `ratio` of the work area's height (no wider than the area), centred in it. @param {{x, y, width, height}} area */
export function squareRect(area, ratio = SQUARE_OF_HEIGHT) {
    const side = Math.max(1, Math.round(Math.min(area.height * ratio, area.width)));
    return {x: Math.round(area.x + (area.width - side) / 2), y: Math.round(area.y + (area.height - side) / 2), width: side, height: side};
}

/** `w` × `h` centred in the area, kept inside its top-left corner. */
export function centred(area, w, h) {
    return {x: Math.max(area.x, Math.round(area.x + (area.width - w) / 2)), y: Math.max(area.y, Math.round(area.y + (area.height - h) / 2))};
}

/**
 * Where on its monitor the pointer is: 'full' in the middle strip (top to bottom), else 'left' or 'right' of the middle; anywhere
 * below `top` (the top bar's bottom edge; above it is no zone, so a drop there puts the app back).
 * @param {number} x @param {number} y @param {{x, y, width, height}} monitor the monitor's whole rectangle @param {number} [top]
 */
export function tileZone(x, y, monitor, top = monitor.y, band = CENTRE_BAND) {
    if (y < top || x < monitor.x || x >= monitor.x + monitor.width) return null;
    const mid = monitor.x + monitor.width / 2;
    if (Math.abs(x - mid) < monitor.width * band / 2) return 'full';
    return x < mid ? 'left' : 'right';
}

/** The part of the work area a zone gives a window: a half, or all of it; two halves keep `gap` px between them. */
export function zoneRect(zone, area, gap = 0) {
    const half = Math.floor((area.width - gap) / 2);
    switch (zone) {
    case 'left': return {x: area.x, y: area.y, width: half, height: area.height};
    case 'right': return {x: area.x + area.width - half, y: area.y, width: half, height: area.height};
    case 'full': return {x: area.x, y: area.y, width: area.width, height: area.height};
    default: return null;
    }
}
