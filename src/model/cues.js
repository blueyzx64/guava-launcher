// Contextual cues: what is dragged toward the island, or just captured, decides what the island offers.

const IMAGE_EXT = /\.(png|jpe?g|webp|gif|bmp|tiff?|avif)$/i;
const TEXT_MIMES = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'STRING', 'TEXT'];

/** The paths and links in a text/uri-list (comments and blank lines dropped). */
export function parseUriList(text) {
    return String(text).split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#'));
}

export const isImagePath = p => IMAGE_EXT.test(p);
export const isWebLink = u => /^https?:\/\//i.test(u);

/**
 * What a drag carries, from its mime types alone (the content is read only once it nears the island):
 * 'image' (picture data), 'files' (a uri list), 'text', or null (nothing the island can use).
 * @returns {{kind: string|null, mime: string|null}}
 */
export function dragKind(mimes) {
    const m = mimes ?? [];
    const img = m.find(t => /^image\/(png|jpeg|webp|bmp|tiff)$/.test(t));
    if (img) return {kind: 'image', mime: img};
    if (m.includes('text/uri-list')) return {kind: 'files', mime: 'text/uri-list'};
    const txt = TEXT_MIMES.find(t => m.includes(t)) ?? m.find(t => t.startsWith('text/plain'));
    if (txt) return {kind: 'text', mime: txt};
    return {kind: null, mime: null};
}

/** A uri list narrowed: one local picture reads as an image, links as a link, the rest as files. */
export function refineFiles(uris) {
    if (uris.length === 1 && uris[0].startsWith('file://') && isImagePath(uris[0])) return 'imageFile';
    if (uris.length && uris.every(isWebLink)) return 'link';
    return 'files';
}

/** Is the pointer near the island: under its top edge, within `reach` px below it and `halfW` either side of its centre. */
export function nearIsland(x, y, {cx, top, reach = 180, halfW = 320}) {
    return y >= 0 && y <= top + reach && Math.abs(x - cx) <= halfW;
}

/** A one-line preview of dragged text. */
export function previewText(t, max = 64) {
    const s = String(t).replace(/\s+/g, ' ').trim();
    return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}
