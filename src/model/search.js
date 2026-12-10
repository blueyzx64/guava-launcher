/**
 * Rank apps for a query. Higher is better; 0 drops the app.
 * Prefix of the name > word prefix > initials ("vsc": Visual Studio Code) > substring > keyword/generic-name match > the letters in
 * order (3 or more typed).
 */
export function score(query, app) {
    const q = query.trim().toLowerCase();
    if (!q) return 1;
    const {n, words, initials, other} = prepared(app);
    if (n === q) return 100;
    if (n.startsWith(q)) return 80;
    if (words.some(w => w.startsWith(q))) return 60;
    if (q.length >= 2 && words.length >= 2 && initials.startsWith(q)) return 50;
    if (n.includes(q)) return 40;
    if (other.includes(q)) return 20;
    if (q.length >= 3 && inOrder(q, n)) return 10;
    return 0;
}

// An app's lower-cased name, words, initials and other text, worked out once (apps are rebuilt when the installed set changes)
const cache = new WeakMap();
function prepared(app) {
    let p = cache.get(app);
    if (!p) {
        const n = app.name.toLowerCase(), words = n.split(/[\s\-_.]+/).filter(Boolean);
        p = {n, words, initials: words.map(w => w[0]).join(''), other: `${app.generic ?? ''} ${app.keywords ?? ''}`.toLowerCase()};
        cache.set(app, p);
    }
    return p;
}

const inOrder = (q, s) => { let i = 0; for (const ch of s) if (ch === q[i]) i++; return i === q.length; };

/**
 * Matches by score; equal scores go by use (`usage`: app id -> weight, higher is used more), then by name ("te": the terminal you use
 * before Telegram).
 */
export function rank(query, apps, limit, usage = null) {
    const u = a => usage?.get(a.id) ?? 0;
    return apps
        .map(a => ({a, s: score(query, a)}))
        .filter(x => x.s > 0)
        .sort((x, y) => y.s - x.s || u(y.a) - u(x.a) || x.a.name.localeCompare(y.a.name))
        .slice(0, limit)
        .map(x => x.a);
}

/** Tools (ruler, text capture, paste as) also show as results: `ocr`, `text`, `paste`, `json`, `ruler`, `measure`. */
export function matchTools(query, tools) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return tools.filter(t => t.words.some(w => w.startsWith(q)) || t.name.toLowerCase().startsWith(q));
}

/** The four round buttons in the search field (Ctrl+1..4). Clipboard opens Paste as instead of filtering. */
export const SEARCH_MODES = Object.freeze([
    {id: 'apps', label: 'Apps', glyph: 'allApps'},
    {id: 'files', label: 'Files', glyph: 'file'},
    {id: 'actions', label: 'Actions', glyph: 'charging'},
    {id: 'clipboard', label: 'Clipboard', glyph: 'paste'},
]);

/**
 * The section title over the rows. Upper-cased by the caller.
 * @param {string} q the trimmed query @param {number} count rows shown @param {number} mode -1 none, else a SEARCH_MODES index
 */
export function sectionTitle(q, count, mode) {
    if (q) return count ? 'Results' : 'No results — Enter searches the web';
    return mode >= 0 ? SEARCH_MODES[mode].label : 'Suggestions';
}

/** Where Enter goes when nothing matches. */
export const webSearchUrl = q => `https://duckduckgo.com/?q=${encodeURIComponent(q.trim())}`;

/**
 * The Ctrl+K actions panel for the chosen row: what applies to its kind, with the key that does it.
 * @param {'App'|'File'|'Action'} kind @param {{favorite?: boolean, newWindow?: boolean}} o
 * @returns {{id: string, label: string, key: string}[]}
 */
export function rowActions(kind, {favorite = false, newWindow = true} = {}) {
    const open = {id: 'open', label: 'Open', key: '↵'};
    const copy = {id: 'copy', label: 'Copy name', key: 'Ctrl C'};
    if (kind === 'App') {
        return [open,
            ...(newWindow ? [{id: 'newWindow', label: 'Open in new window', key: 'Ctrl ↵'}] : []),
            {id: 'pin', label: favorite ? 'Unpin from dock' : 'Pin to dock', key: 'Ctrl P'},
            {id: 'show', label: 'Show in Files', key: 'Ctrl O'},
            copy];
    }
    if (kind === 'File') return [open, {id: 'show', label: 'Show in Files', key: 'Ctrl O'}, copy];
    return [open, copy];
}

/** Files mode: recent files whose name holds the query (all of them, newest first, when it is empty). */
export function matchFiles(query, files, limit) {
    const q = query.trim().toLowerCase();
    return files.filter(f => !q || f.name.toLowerCase().includes(q)).slice(0, limit);
}
