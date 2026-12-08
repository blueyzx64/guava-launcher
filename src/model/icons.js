// The island's icons. App icons are not here: apps keep their own icon.

/**
 * The symbolic icon of every glyph: GNOME's own (Adwaita names), so the island matches Quick Settings, or a `guava-*` file in
 * ui/icons on GNOME's grid, from GNOME's CC0 icon development kit or drawn for Guava.
 */
export const THEME_ICONS = Object.freeze({
    emoji: 'face-smile',
    search: 'system-search', allApps: 'guava-app-grid', media: 'guava-music-note', nav: 'find-location', timer: 'guava-stopwatch',
    downloads: 'folder-download', quick: 'guava-sliders', overview: 'guava-windows', desktop: 'video-display',
    ruler: 'guava-ruler', trash: 'user-trash', ocr: 'guava-text-capture', paste: 'edit-paste', clipboard: 'edit-paste',
    pasteAs: 'guava-magic-wand', pin: 'view-pin', color: 'color-select', file: 'text-x-generic', rec: 'media-record',
    screenshot: 'camera-photo', back: 'go-previous', forward: 'go-next', more: 'guava-more', moreDown: 'guava-more-down',
    close: 'window-close', check: 'object-select', prev: 'media-skip-backward', next: 'media-skip-forward',
    play: 'media-playback-start', pause: 'media-playback-pause', turn: 'guava-curved-arrow-right',
    turnLeft: 'guava-curved-arrow-left', straight: 'go-up', uturn: 'guava-uturn', wifi: 'network-wireless',
    bluetooth: 'bluetooth', dnd: 'notifications-disabled', night: 'night-light', volume: 'audio-volume-high',
    brightness: 'display-brightness', history: 'guava-clock', bell: 'preferences-system-notifications',
    charging: 'battery-full-charging', battery: 'battery-good', mic: 'audio-input-microphone', micOff: 'microphone-disabled',
    caps: 'guava-caps-lock', keyboard: 'input-keyboard', leaf: 'power-profile-power-saver', ethernet: 'network-wired',
    warning: 'dialog-warning', plain: 'format-justify-left', format: 'format-indent-more', codeBlock: 'guava-code',
    xmlBlock: 'guava-file-code', mask: 'guava-eye-crossed', stringLiteral: 'guava-string-literal',
    tsInterfaces: 'guava-ts-interfaces', goStruct: 'guava-go-struct', minify: 'guava-compress', jsonLines: 'view-list',
    base64: 'guava-base-64', urlCodec: 'insert-link', fetch: 'guava-external-link', markdownTable: 'guava-view-grid',
    jsonRows: 'guava-json-rows', linesArray: 'guava-lines-array',
});

export const ICON = Object.freeze(Object.fromEntries(Object.keys(THEME_ICONS).map(k => [k, k])));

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
    ['emoji', 'Emoji', ICON.emoji],
]);

/**
 * The tools that sit in the search field's row. Every action stays searchable by name.
 */
export const SEARCH_SHORTCUTS = Object.freeze(['ruler', 'ocr', 'color', 'paste', 'clipboard', 'emoji']);

/** Icons of the Paste as rows, by transform id. */
export const PASTE_ICONS = Object.freeze({
    plain: ICON.plain, format: ICON.format, codeBlock: ICON.codeBlock, xmlBlock: ICON.xmlBlock, mask: ICON.mask,
    stringLiteral: ICON.stringLiteral, tsInterfaces: ICON.tsInterfaces, goStruct: ICON.goStruct, minify: ICON.minify,
    jsonLines: ICON.jsonLines, base64: ICON.base64, urlCodec: ICON.urlCodec, fetch: ICON.fetch,
    markdownTable: ICON.markdownTable, jsonRows: ICON.jsonRows, linesArray: ICON.linesArray,
});

/** Tool colours in search results. */
export const TOOL_COLORS = Object.freeze({ruler: '#14b8c4', ocr: '#f472b6', paste: '#6ea8fe', color: '#a78bfa', clipboard: '#ffd60a'});
