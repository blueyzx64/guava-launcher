import {clamp} from './math.js';

/** Text capture: pure helpers. Rectangles are {x, y, w, h} in global coordinates, as the monitor's {x, y, width, height}. */
const MIN_DRAG = 8;

/**
 * The rectangle between two drag points, whichever way it was dragged, clamped to the monitor.
 * @returns {{x:number,y:number,w:number,h:number}|null} null when either side is under MIN_DRAG px
 */
export function normaliseRect(a, b, monitor) {
    const x1 = clamp(Math.round(Math.min(a.x, b.x)), monitor.x, monitor.x + monitor.width);
    const x2 = clamp(Math.round(Math.max(a.x, b.x)), monitor.x, monitor.x + monitor.width);
    const y1 = clamp(Math.round(Math.min(a.y, b.y)), monitor.y, monitor.y + monitor.height);
    const y2 = clamp(Math.round(Math.max(a.y, b.y)), monitor.y, monitor.y + monitor.height);
    if (x2 - x1 < MIN_DRAG || y2 - y1 < MIN_DRAG) return null;
    return {x: x1, y: y1, w: x2 - x1, h: y2 - y1};
}

/**
 * Tidy tesseract output: trailing spaces go, runs of blank lines collapse to one, and the text is
 * trimmed. Without keepLineBreaks every line is joined to the next with a single space.
 */
export function formatOcrText(raw, {keepLineBreaks = true} = {}) {
    const lines = raw.replace(/\r\n?/g, '\n').split('\n').map(l => l.replace(/[ \t\f\v]+$/, ''));
    const text = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
    if (keepLineBreaks) return text;
    return text.split('\n').map(l => l.trim()).filter(Boolean).join(' ');
}

export function charCountLabel(text) {
    const n = [...text].length;
    return `Copied ${n} ${n === 1 ? 'character' : 'characters'}`;
}

/** Command line that prints the text of an image to stdout (tesseract 5, English, uniform block). */
export function tesseractArgv(file) {
    return ['tesseract', file, 'stdout', '-l', 'eng', '--psm', '6'];
}
