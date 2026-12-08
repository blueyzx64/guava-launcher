import {GROUPS} from './emojiData.js';

export const EMOJI = Object.freeze({cols: 10, cell: 44, rows: 5, title: 24, found: 100, recent: 30});

const parse = lines => lines.split('\n').map(line => {
    const at = line.indexOf(' ');
    return {char: line.slice(0, at), name: line.slice(at + 1)};
});

let all = null;
/** The groups, parsed on first use: [{tab, title, list}]. */
export function emojiGroups() {
    all ??= GROUPS.map(([tab, title, lines]) => ({tab, title, list: parse(lines)}));
    return all;
}

/** A view as the grid draws it: each section's title, then its emoji in rows. Empty sections are left out. */
export function emojiRows(sections) {
    return sections.filter(s => s.list.length).flatMap(s => [s.title,
        ...Array.from({length: Math.ceil(s.list.length / EMOJI.cols)}, (_, i) => s.list.slice(i * EMOJI.cols, (i + 1) * EMOJI.cols))]);
}

/** Emoji whose name has a word starting with every word typed; names that begin with the query come first. */
export function searchEmoji(query, limit = EMOJI.found) {
    const q = query.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    if (!words.length) return [];
    const hits = emojiGroups().flatMap(g => g.list).filter(e => {
        const names = e.name.split(/[\s:,-]+/);
        return words.every(w => names.some(n => n.startsWith(w)));
    });
    return [...hits.filter(e => e.name.startsWith(q)), ...hits.filter(e => !e.name.startsWith(q))].slice(0, limit);
}

/** The recently used, newest first, with `char` moved to the front. */
export const addRecent = (recent, char) => [char, ...recent.filter(c => c !== char)].slice(0, EMOJI.recent);
