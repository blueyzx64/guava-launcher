// The clipboard's history: text, pictures and files copied, newest first, pins kept on top and never dropped. Plain data, no GJS.

export const CLIP = Object.freeze({
    max: 50, // unpinned entries kept
    textMax: 100 * 1024, // characters of one text entry
    shown: 7, // rows the card shows before it scrolls
    row: 48,
});

/** A stable key for an entry's content, so copying the same thing twice moves it up instead of adding it again. */
export function clipKey(e) {
    if (e.kind === 'text') return `t:${e.text}`;
    if (e.kind === 'files') return `f:${e.uris.join('\n')}`;
    return `i:${e.hash}`;
}

/**
 * The history after a copy: the entry goes on top (a pinned twin stays pinned where pins are), the oldest unpinned ones beyond
 * `CLIP.max` leave. Returns {list, dropped} (dropped: entries gone, whose picture files the caller deletes).
 */
export function addEntry(list, e) {
    const key = clipKey(e);
    const twin = list.find(x => clipKey(x) === key);
    const entry = {...e, pinned: twin?.pinned ?? false, id: twin?.id ?? e.id};
    const rest = list.filter(x => x !== twin);
    const next = order([entry, ...rest]);
    const unpinned = next.filter(x => !x.pinned);
    const dropped = unpinned.slice(CLIP.max);
    return {list: next.filter(x => !dropped.includes(x)), dropped};
}

export function order(list) {
    return [...list.filter(x => x.pinned).sort((a, b) => (a.pinnedAt ?? 0) - (b.pinnedAt ?? 0)), ...list.filter(x => !x.pinned)];
}

export function setPinned(list, id, pinned, now = Date.now()) {
    return order(list.map(x => (x.id === id ? {...x, pinned, pinnedAt: pinned ? now : undefined} : x)));
}

/** Returns {list, dropped}. */
export function removeEntry(list, id) {
    return {list: list.filter(x => x.id !== id), dropped: list.filter(x => x.id === id)};
}

export function clearUnpinned(list) {
    return {list: list.filter(x => x.pinned), dropped: list.filter(x => !x.pinned)};
}

/** What the clipboard's mime types hold, in the order it is read: files, then a picture, then text. */
export function clipKind(mimes = []) {
    if (mimes.includes('x-special/gnome-copied-files') || mimes.includes('text/uri-list')) return {kind: 'files', mime: mimes.includes('text/uri-list') ? 'text/uri-list' : 'x-special/gnome-copied-files'};
    const img = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp'].find(m => mimes.includes(m));
    if (img) return {kind: 'image', mime: img};
    const txt = ['text/plain;charset=utf-8', 'UTF8_STRING', 'text/plain', 'STRING', 'TEXT'].find(m => mimes.includes(m));
    if (txt) return {kind: 'text', mime: txt};
    return {kind: null, mime: null};
}

/** A copy a password manager marked secret (KDE's convention): never kept or announced. */
export const isSecret = (mimes = []) => mimes.includes('x-kde-passwordManagerHint');

// Password managers that do not set that hint: a copy made while one of them has the focus is never kept either
const VAULTS = /(^|[.\-])(bitwarden|1password|keepassxc|keepass2|keepassx|secrets|seahorse|passwordsafe|enpass|proton\.?pass|nordpass|dashlane)([.\-]|$)/i;
export const isVault = (appId = '', wmClass = '') => VAULTS.test(String(appId).replace(/\.desktop$/, '')) || VAULTS.test(String(wmClass));

const TERMINALS = /(^|[.\-])(console|ptyxis|terminal|kitty|alacritty|foot|footclient|wezterm|konsole|ghostty|tilix|terminator|xterm|blackbox|kgx|contour|rio|warp)([.\-]|$)/i;
/** Is the focused app a terminal (paste there is Ctrl+Shift+V)? From its app id and window class. */
export const isTerminal = (appId = '', wmClass = '') => TERMINALS.test(String(appId).replace(/\.desktop$/, '')) || TERMINALS.test(String(wmClass));

/** URIs out of text/uri-list or GNOME's copied-files ("copy\nuri\nuri"); comments and blanks skipped. */
export function parseCopiedFiles(str) {
    return str.split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith('#') && s !== 'copy' && s !== 'cut' && s.includes(':'));
}

const base = uri => decodeURIComponent(uri.replace(/\/+$/, '').split('/').pop() || uri);

/** The words an entry shows: {title, body} for the copy alert, and `line` for its row in the card. */
export function describe(e) {
    if (e.kind === 'text') {
        const one = e.text.replace(/\s+/g, ' ').trim();
        return {title: 'Copied', body: one.slice(0, 120), line: one.slice(0, 160)};
    }
    if (e.kind === 'files') {
        const n = e.uris.length, names = e.uris.map(base);
        return {title: n === 1 ? 'File copied' : `${n} files copied`, body: names.join(', ').slice(0, 120), line: names.join(', ').slice(0, 160)};
    }
    const size = e.w && e.h ? `${e.w} × ${e.h}` : 'Picture';
    return {title: 'Image copied', body: size, line: size};
}

export function serialise(list) {
    return JSON.stringify({v: 1, entries: list.map(({id, kind, text, uris, path, hash, mime, w, h, pinned, pinnedAt, at}) =>
        ({id, kind, text, uris, path, hash, mime, w, h, pinned, pinnedAt, at}))});
}

/** Read back what serialise wrote; anything unreadable gives an empty history. */
export function deserialise(str) {
    try {
        const d = JSON.parse(str);
        if (d?.v !== 1 || !Array.isArray(d.entries)) return [];
        return order(d.entries.filter(e => (e.kind === 'text' && typeof e.text === 'string') || (e.kind === 'files' && Array.isArray(e.uris)) ||
            (e.kind === 'image' && typeof e.path === 'string')));
    } catch {
        return [];
    }
}
