// SPDX-License-Identifier: GPL-3.0-or-later
/** Where windows go: the centred square a new window opens at, and the screen-edge zones an app dragged out of the island tiles to. */

export const SQUARE_OF_HEIGHT = 0.7; // a new window's side, as a share of the work area's height
export const EDGE_PX = 48; // how close to a monitor edge the pointer must be for that edge's zone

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
 * The zone the pointer is in on its monitor: 'left' or 'right' near those edges, 'top' (fill the screen) near the top, else null.
 * @param {number} x @param {number} y @param {{x, y, width, height}} monitor the monitor's whole rectangle
 */
export function tileZone(x, y, monitor, edge = EDGE_PX) {
    if (x < monitor.x + edge) return 'left';
    if (x >= monitor.x + monitor.width - edge) return 'right';
    if (y < monitor.y + edge) return 'top';
    return null;
}

/** The rectangle a zone gives a window in the work area: a half for left and right, all of it for top. */
export function zoneRect(zone, area) {
    const half = Math.floor(area.width / 2);
    switch (zone) {
    case 'left': return {x: area.x, y: area.y, width: half, height: area.height};
    case 'right': return {x: area.x + area.width - half, y: area.y, width: half, height: area.height};
    case 'top': return {x: area.x, y: area.y, width: area.width, height: area.height};
    default: return null;
    }
}
