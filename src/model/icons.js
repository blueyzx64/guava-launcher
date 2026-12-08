// The island's line icons: 24 x 24 paths, round caps and joins.
// `w` is the stroke width at 24 px (default 1.8); `fill` paints the shape instead of stroking it.
// App icons are not here: apps keep their own icon.

const CLOCK = 'M12 3a9 9 0 1 0 0 18a9 9 0 0 0 0-18zM12 7v5l3 2';

export const GLYPHS = Object.freeze({
    search: {d: 'M11 4a7 7 0 1 0 0 14a7 7 0 0 0 0-14zM20 20l-4-4'},
    allApps: {d: 'M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h6v6h-6z'},
    media: {d: 'M9 18V6l10-2v12M9 18a3 3 0 1 1-3-3a3 3 0 0 1 3 3zM19 16a3 3 0 1 1-3-3a3 3 0 0 1 3 3z'},
    nav: {d: 'M12 21s-6-5.5-6-11a6 6 0 1 1 12 0c0 5.5-6 11-6 11zM12 12a2 2 0 1 0 0-4a2 2 0 0 0 0 4z'},
    timer: {d: CLOCK},
    downloads: {d: 'M12 4v11M7 11l5 5 5-5M5 20h14'},
    quick: {d: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6M6 14v6'},
    overview: {d: 'M4 6h16v12H4zM4 10h16M9 10v8'},
    desktop: {d: 'M3 5h18v11H3zM9 20h6M12 16v4'},
    ruler: {d: 'M3 9h18v6H3zM7 9v3M11 9v4M15 9v3M19 9v4'},
    trash: {d: 'M4 7h16M9 7V4.5h6V7M6.5 7l1 12.5h9l1-12.5M10 11v5.5M14 11v5.5'},
    // Extract text: lines of text inside a scan frame
    ocr: {d: 'M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3M8 9h8M8 12h8M8 15h5'},
    paste: {d: 'M9 3h6v4H9zM7 5H5v16h14V5h-2M9 13h6M9 17h4'},
    clipboard: {d: 'M9 3h6v4H9zM7 5H5v16h14V5h-2M9 13h6M9 17h4'},
    // Paste as: a clipboard whose corner turns into a sparkle
    pasteAs: {d: 'M9 3h6v4H9zM7 5H5v16h6M17 5h2v5M16.5 13l1.1 2.6 2.6 1.1-2.6 1.1-1.1 2.6-1.1-2.6-2.6-1.1 2.6-1.1z'},
    pin: {d: 'M9 4h6M10 4v5l-3 3v2h10v-2l-3-3V4M12 14v6'},
    // an eyedropper: the bulb at the top right, the tube down to the tip
    color: {d: 'M14.5 4.5a2.5 2.5 0 0 1 3.5 0l1.5 1.5a2.5 2.5 0 0 1 0 3.5L17 12l-5-5zM13.5 8.5L6 16l-1 4 4-1 7.5-7.5'},
    file: {d: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6'},
    rec: {d: 'M12 7a5 5 0 1 0 0 10a5 5 0 0 0 0-10z', fill: true},
    screenshot: {d: 'M4 8h4l2-3h4l2 3h4v11H4zM12 17a3.5 3.5 0 1 0 0-7a3.5 3.5 0 0 0 0 7z'},
    back: {d: 'M15 5l-7 7 7 7', w: 1.9},
    forward: {d: 'M9 6l6 6-6 6', w: 2},
    more: {d: 'M6 7l5 5-5 5M13 7l5 5-5 5', w: 2}, // the top bar's »: folded menu titles
    moreDown: {d: 'M7 6l5 5 5-5M7 13l5 5 5-5', w: 2}, // the top bar's drawer of items that do not fit (turns over while it is open)
    close: {d: 'M6 6l12 12M18 6L6 18', w: 2},
    check: {d: 'M5 12.5l4.5 4.5L19 7.5', w: 2.4},
    prev: {d: 'M20 5v14l-9-7zM11 5v14l-9-7z', fill: true},
    next: {d: 'M4 5v14l9-7zM13 5v14l9-7z', fill: true},
    play: {d: 'M7 4.5v15l12-7.5z', fill: true},
    pause: {d: 'M7.2 5h1.6a1.2 1.2 0 0 1 1.2 1.2v11.6a1.2 1.2 0 0 1-1.2 1.2H7.2A1.2 1.2 0 0 1 6 17.8V6.2A1.2 1.2 0 0 1 7.2 5zM15.2 5h1.6a1.2 1.2 0 0 1 1.2 1.2v11.6a1.2 1.2 0 0 1-1.2 1.2h-1.6a1.2 1.2 0 0 1-1.2-1.2V6.2A1.2 1.2 0 0 1 15.2 5z', fill: true},
    turn: {d: 'M8 20v-8a4 4 0 0 1 4-4h8M16 4l4 4-4 4', w: 2.2},
    turnLeft: {d: 'M16 20v-8a4 4 0 0 0-4-4H4M8 4L4 8l4 4', w: 2.2},
    straight: {d: 'M12 21V5M6 11l6-6 6 6', w: 2.2},
    uturn: {d: 'M7 21V9a5 5 0 0 1 10 0v8M13 13l4 4 4-4', w: 2.2},
    wifi: {d: 'M2 9a15 15 0 0 1 20 0M5 12.5a10 10 0 0 1 14 0M8.5 16a5 5 0 0 1 7 0M12 19.5h.01'},
    bluetooth: {d: 'M7 7l10 10-5 4V3l5 4L7 17'},
    dnd: {d: 'M20 14A8 8 0 1 1 10 4a6 6 0 0 0 10 10z'},
    night: {d: 'M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2'},
    volume: {d: 'M4 9v6h4l5 4V5L8 9zM16.5 9a4 4 0 0 1 0 6'},
    brightness: {d: 'M12 8a4 4 0 1 0 0 8a4 4 0 0 0 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5'},
    history: {d: CLOCK},
    bell: {d: 'M6 16v-5a6 6 0 0 1 12 0v5l2 2H4zM10 20a2 2 0 0 0 4 0'},
    charging: {d: 'M13 3L5 14h6l-1 7 8-11h-6z'},
    battery: {d: 'M4 7h13a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2zM22 11v2M5 10v4'},
    mic: {d: 'M12 3a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V6a3 3 0 0 0-3-3zM5 11a7 7 0 0 0 14 0M12 18v3'},
    micOff: {d: 'M3 3l18 18M9 9v2a3 3 0 0 0 5 2.2M15 9.3V6a3 3 0 0 0-5.7-1.3M5 11a7 7 0 0 0 11.5 5.4M12 18v3'},
    caps: {d: 'M12 4l7 8h-4v5H9v-5H5zM9 20h6'},
    keyboard: {d: 'M4 6h16a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM6 10h.01M10 10h.01M14 10h.01M18 10h.01M7 14h10'},
    leaf: {d: 'M5 19c0-8 6-14 15-14 0 9-6 15-14 15M5 19l7-7'},
    ethernet: {d: 'M4 6h16v8H4zM9 14v4M15 14v4M7 18h10'},
    warning: {d: 'M12 3l10 18H2zM12 10v4M12 17.5h.01'},
    // Paste as rows
    plain: {d: 'M4 6h16M4 12h10M4 18h13'},
    format: {d: 'M4 6h10M8 12h12M4 18h10'},
    codeBlock: {d: 'M8 8l-4 4 4 4M16 8l4 4-4 4'},
    xmlBlock: {d: 'M9 4H6v16h3M15 4h3v16h-3'},
    mask: {d: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z'},
    stringLiteral: {d: 'M6 8h4v4a4 4 0 0 1-4 4M14 8h4v4a4 4 0 0 1-4 4'},
    tsInterfaces: {d: 'M4 5h16v14H4zM8 10h8M12 10v6'},
    goStruct: {d: 'M5 6h14v12H5zM9 10h6M9 14h4'},
    minify: {d: 'M4 12h16M8 8l-4 4 4 4M16 8l4 4-4 4'},
    jsonLines: {d: 'M5 5h14M5 9h14M5 13h14M5 17h14'},
    base64: {d: 'M7 4v16M17 4v16M3 8h8M13 16h8'},
    urlCodec: {d: 'M10 14a4 4 0 0 0 6 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-6 0l-3 3a4 4 0 0 0 6 6l1-1'},
    fetch: {d: 'M4 12h12M12 7l5 5-5 5M20 5v14'},
    markdownTable: {d: 'M4 5h16v14H4zM4 10h16M10 5v14'},
    jsonRows: {d: 'M8 4H6v16h2M16 4h2v16h-2M12 8v8'},
    linesArray: {d: 'M8 4H5v16h3M16 4h3v16h-3M10 9h4M10 15h4'},
});

/**
 * GNOME's own symbolic icon for a glyph (Adwaita names, or our `guava-*` files in ui/icons drawn on GNOME's grid), so the island's
 * icons match Quick Settings'. A glyph without an entry has no GNOME counterpart and keeps its drawn line icon.
 */
export const THEME_ICONS = Object.freeze({
    search: 'system-search', allApps: 'view-app-grid', media: 'audio-x-generic', nav: 'find-location', timer: 'alarm',
    downloads: 'folder-download', desktop: 'video-display', ruler: 'guava-ruler', trash: 'user-trash', ocr: 'guava-text-capture',
    paste: 'edit-paste', clipboard: 'edit-paste', pin: 'view-pin', color: 'color-select', file: 'text-x-generic', rec: 'media-record',
    screenshot: 'camera-photo', back: 'go-previous', forward: 'go-next', close: 'window-close', check: 'object-select',
    prev: 'media-skip-backward', next: 'media-skip-forward', play: 'media-playback-start', pause: 'media-playback-pause', straight: 'go-up',
    wifi: 'network-wireless', bluetooth: 'bluetooth', dnd: 'notifications-disabled', night: 'night-light', volume: 'audio-volume-high',
    brightness: 'display-brightness', history: 'document-open-recent', bell: 'preferences-system-notifications',
    charging: 'battery-full-charging', battery: 'battery-good', mic: 'audio-input-microphone', micOff: 'microphone-disabled',
    keyboard: 'input-keyboard', leaf: 'power-profile-power-saver', ethernet: 'network-wired', warning: 'dialog-warning',
    plain: 'format-justify-left', format: 'format-indent-more', mask: 'view-conceal', jsonLines: 'view-list', urlCodec: 'insert-link',
    fetch: 'send-to', markdownTable: 'x-office-spreadsheet', quick: 'emblem-system', overview: 'view-grid',
});

export const ICON = Object.freeze(Object.fromEntries(Object.keys(GLYPHS).map(k => [k, k])));

/** Orbs: background activities and running tools. `bg` fills the circle, `fg` draws the glyph. */
export const ORBS = Object.freeze({
    media: {label: 'Media, in background', bg: '#e5483b', fg: '#ffffff', icon: ICON.media},
    nav: {label: 'Navigation, in background', bg: '#1f9d55', fg: '#ffffff', icon: ICON.nav},
    timer: {label: 'Timer, in background', bg: '#f5a524', fg: '#1b1405', icon: ICON.timer},
    downloads: {label: 'Downloads, in background', bg: '#8b6cf0', fg: '#ffffff', icon: ICON.downloads},
    rec: {label: 'Screen recording', bg: '#3a0d0b', fg: '#ff453a', icon: ICON.rec},
    ruler: {label: 'Screen ruler is on, click to stop', bg: '#14b8c4', fg: '#04282c', icon: ICON.ruler},
    ocr: {label: 'Text capture is on, click to stop', bg: '#f472b6', fg: '#3b0a24', icon: ICON.ocr},
    color: {label: 'Color picker is on, click to stop', bg: '#a78bfa', fg: '#1e0b3b', icon: ICON.color},
    desktop: {label: 'Hidden windows', bg: '#2a2c33', fg: '#ffffff', icon: ICON.desktop},
    power: {label: 'Battery almost empty', bg: '#3a0d0b', fg: '#ff453a', icon: 'battery'},
});

/** Every action the search finds by name, in order (the tools among them also sit beside the field, SEARCH_SHORTCUTS). */
export const SEARCH_ACTIONS = Object.freeze([
    ['allApps', 'All apps', ICON.allApps],
    ['media', 'Media', ICON.media],
    ['nav', 'Navigation', ICON.nav],
    ['timer', 'Timer', ICON.timer],
    ['downloads', 'Notifications and downloads', ICON.downloads],
    ['quick', 'Quick settings', ICON.quick],
    ['overview', 'Overview', ICON.overview],
    ['desktop', 'Show desktop', ICON.desktop],
    ['ruler', 'Screen ruler', ICON.ruler],
    ['ocr', 'Text capture (OCR)', ICON.ocr],
    ['paste', 'Paste as', ICON.pasteAs],
    ['clipboard', 'Clipboard', ICON.clipboard],
    ['screenshot', 'Screenshot', ICON.screenshot],
    ['color', 'Color picker', ICON.color],
]);

/**
 * The tools that sit in the search field's row. Every action stays searchable by name.
 */
export const SEARCH_SHORTCUTS = Object.freeze(['ruler', 'ocr', 'color', 'paste', 'clipboard']);

/** Icons of the Paste as rows, by transform id. */
export const PASTE_ICONS = Object.freeze({
    plain: ICON.plain, format: ICON.format, codeBlock: ICON.codeBlock, xmlBlock: ICON.xmlBlock, mask: ICON.mask,
    stringLiteral: ICON.stringLiteral, tsInterfaces: ICON.tsInterfaces, goStruct: ICON.goStruct, minify: ICON.minify,
    jsonLines: ICON.jsonLines, base64: ICON.base64, urlCodec: ICON.urlCodec, fetch: ICON.fetch,
    markdownTable: ICON.markdownTable, jsonRows: ICON.jsonRows, linesArray: ICON.linesArray,
});

/** Tool colours in search results. */
export const TOOL_COLORS = Object.freeze({ruler: '#14b8c4', ocr: '#f472b6', paste: '#6ea8fe', color: '#a78bfa', clipboard: '#ffd60a'});
