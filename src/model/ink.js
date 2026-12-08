/**
 * Text and icon colours on liquid glass. Code names its colours for the solid dark island; on glass they become one of two
 * inks per style, light on dark glass and dark on light glass. White and tints are left alone (they sit on their own fills).
 */
export const INK = Object.freeze({
    dark: {main: '#f8f8fa', second: '#ececf0'},
    light: {main: '#1c1c21', second: '#2c2c32'},
});
const MAIN = ['#f4f6f8', '#e1e6ea', '#e8edf1', '#d1d5db', 'rgba(235,235,245,0.8)'];
const SECOND = ['#aeb7c0', '#c3cbd3'];

let mode = null;

/** @param {'dark'|'light'|null} m the glass style, or null for the solid island */
export function setInk(m) { mode = m; }

export const inkMode = () => mode;

export function ink(color) {
    if (!mode) return color;
    if (MAIN.includes(color)) return INK[mode].main;
    if (SECOND.includes(color) || color.startsWith('rgba(235,235,245')) return INK[mode].second;
    return color;
}
