// Panel sizes on the pill, in logical px: search 640 wide with its height from the rows, All apps 700 x 400, cards 440 wide
// with 16 px padding top and bottom and a 32 px header with 8 px under it.

const RADIUS = 28;
const PAD = 16, HEAD = 40;
const S = {pad: 12, field: 44, icons: 0, chips: 32, sect: 24, row: 44, foot: 44, end: 8}; // icons: the tools moved into the field row

/** Search: field, the twelve shortcuts, the Recent chips (when there are any), a section title, the rows and the footer. */
export function searchHeight(count, chips = false) {
    return S.pad + S.field + S.icons + (chips ? S.chips : 0) + S.sect + Math.max(1, count) * S.row + S.foot + S.end;
}

import {CLIP} from './clipHistory.js';
import {DESK} from './desktopGrid.js';

const card = (body, w = 440) => ({w, h: PAD * 2 + (body > 0 ? HEAD + body : 32), r: RADIUS});

/**
 * @param {string} state search | apps | mediaCard | navCard | timerCard | downloadsCard | quickSettings | paste | clipboard | inbox
 * @param {object} o {count, chips} search; {running} a card whose activity may not run; {notice, downloads}; {options, caseRow}; {entries}
 * @returns {{w:number, h:number, r:number}}
 */
export function panelSize(state, o = {}) {
    const on = o.running !== false;
    switch (state) {
    case 'search': return {w: 640, h: searchHeight(o.count ?? 5, o.chips), r: RADIUS};
    case 'apps': return {w: 700, h: 400, r: RADIUS};
    // art row 56, progress bar 4 with 14 above and 10 below, transport 52
    case 'mediaCard': return card(on ? 56 + 28 + 52 : 20);
    // tile and figures 56, the ETA line 24
    case 'navCard': return card(on ? 56 + (o.eta ? 24 : 0) : 20);
    // digits 56, 12, transport 52; idle: the presets row
    case 'timerCard': return card(on ? 56 + 12 + 52 : 32);
    // message row 56 + 8, caption 22, 48 per download (one to two rows)
    case 'downloadsCard': return card((o.notice ? 64 : 0) + 22 + 48 * Math.max(1, Math.min(2, o.downloads ?? 0)));
    // 360 x 150: the header, then the dot, time and Stop
    case 'recCard': return {w: 360, h: 150, r: RADIUS};
    case 'desktopCard': return card(DESK.h, DESK.card);
    // toggles 64, 10, two slider rows of 40
    case 'quickSettings': return card(64 + 10 + 80, 520);
    // preview 28, 34 per format, the Case row 36, the history row 42
    case 'paste': return card(28 + 34 * (o.options ?? 5) + (o.caseRow ? 36 : 0) + 42);
    // the clipboard: 48 per entry, seven before it scrolls; empty, its empty state (112)
    case 'clipboard': return card(o.entries ? CLIP.row * Math.min(o.entries, CLIP.shown) : 112, 480);
    // the emoji: field 36, tabs 32 with 8 around, a section title 24 and five rows of 44
    case 'emoji': return card(36 + 48 + 24 + 5 * 44, 480);
    // 440 x 340: header, up to six rows
    case 'inbox': return {w: 440, h: 340, r: RADIUS};
    // the calendar: GNOME's own row at its natural size (ui/calendarCard.js measures it)
    case 'calendarCard': return {w: o.w ?? 600, h: o.h ?? 520, r: RADIUS};
    // a picture's colour picker: the picture fitted into at most 664 x 420 (model/imagePick.js pickSize), the card around it
    case 'imagePick': return {w: o.w ?? 440, h: o.h ?? 300, r: RADIUS};
    default: throw new RangeError(`unknown panel: ${state}`);
    }
}
