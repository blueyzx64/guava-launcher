/* global TextEncoder, TextDecoder */
/**
 * "Paste as": detect what the clipboard holds and offer pure text transforms.
 * No gi/Shell imports; every function is deterministic and works offline.
 * Transforms that need a particular input (JSON, cURL, table) throw when it is
 * missing; `suggest` only offers them for matching input.
 */

const IDENTIFIER = /^[A-Za-z_$][\w$]*(?:[.-][\w$]+)*$/;
const WORD = /\p{Lu}+(?!\p{Ll})\d*|\p{Lu}?\p{Ll}+\d*|\d+\p{Ll}*/gu;
const ACRONYMS = new Set(['ID', 'URL', 'UUID', 'API', 'HTTP']);
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';


function parseJson(text) {
    const t = text.trim();
    if (!/^[[{]/.test(t)) return undefined;
    try {
        return JSON.parse(t);
    } catch {
        return undefined;
    }
}

function parseDelimited(text, delimiter) {
    const s = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
    const rows = [];
    let row = [];
    let cell = '';
    let quoted = false;
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (quoted) {
            if (c !== '"') cell += c;
            else if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false;
        } else if (c === '"' && cell === '') quoted = true;
        else if (c === delimiter) { row.push(cell.trim()); cell = ''; } else if (c === '\n') {
            row.push(cell.trim());
            rows.push(row);
            row = [];
            cell = '';
        } else cell += c;
    }
    row.push(cell.trim());
    rows.push(row);
    return rows;
}

/** Rows of a TSV or CSV clipboard (header first), or null when it is not one. */
function tableRows(text) {
    for (const delimiter of ['\t', ',']) {
        const rows = parseDelimited(text, delimiter);
        if (rows.length >= 2 && rows[0].length >= 2 && rows.every(r => r.length === rows[0].length))
            return rows;
    }
    return null;
}

/** @returns {'json'|'curl'|'table'|'identifier'|'text'} */
export function detect(text) {
    const t = text.trim();
    if (parseJson(t) !== undefined) return 'json';
    if (/^curl\s/.test(t)) return 'curl';
    if (tableRows(t)) return 'table';
    if (t.length <= 80 && IDENTIFIER.test(t)) return 'identifier';
    return 'text';
}


const KEY_WORDS = 'password|passwd|pwd|secret|token(?!s)|api[_-]?key|access[_-]?key';
const SECRET_RULES = [
    /\b(?<s>sk-[A-Za-z0-9_-]{16,})/g,
    /\b(?<s>gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/g,
    /\b(?<s>(?:AKIA|ASIA)[0-9A-Z]{16})\b/g,
    /\b(?<s>xox[abprs]-[A-Za-z0-9-]{10,})/g,
    /\b(?<s>eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g,
    /(?<pre>\bBearer\s+)(?<s>[A-Za-z0-9._~+/=-]{8,})/gi,
    new RegExp(`(?<pre>["']?[\\w.-]*(?:${KEY_WORDS})[\\w.-]*["']?\\s*[:=]\\s*["']?)(?<s>[^\\s"',;&]{4,})`, 'gi'),
    /\b(?<s>[a-f0-9]{32,})\b/gi,
    /(?<![A-Za-z0-9+/_-])(?<s>(?=[A-Za-z0-9+/_-]*\d)(?=[A-Za-z0-9+/_-]*[a-z])(?=[A-Za-z0-9+/_-]*[A-Z])[A-Za-z0-9+/_-]{40,}={0,2})/g,
];

export function hasSecrets(text) {
    return SECRET_RULES.some(re => text.search(re) >= 0);
}

function maskValue(value) {
    return value.length >= 12 ? `${value.slice(0, 4)}********` : '********';
}

export function maskSecrets(text) {
    return SECRET_RULES.reduce(
        (out, re) => out.replace(re, (...args) => {
            const {pre = '', s} = args.at(-1);
            return pre + maskValue(s);
        }),
        text);
}


export function plainText(text) {
    return text
        .replace(/\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g, '')
        .replace(/[‘’]/g, "'")
        .replace(/[“”]/g, '"')
        .replace(/[​-‍⁠﻿]/g, '')
        .replace(/\r\n?/g, '\n')
        .replace(/[ \t]+$/gm, '');
}

function dedent(text) {
    const lines = text.replace(/\r\n?/g, '\n').replace(/^\s*\n|\s+$/g, '').split('\n');
    const indents = lines.filter(l => l.trim()).map(l => l.match(/^[ \t]*/)[0].length);
    const cut = indents.length ? Math.min(...indents) : 0;
    return lines.map(l => l.slice(cut).trimEnd()).join('\n');
}

/** Pretty-printed JSON when the clipboard is JSON, otherwise dedented text. */
export function format(text) {
    const json = parseJson(text);
    return json === undefined ? dedent(text) : JSON.stringify(json, null, 2);
}

export function guessLanguage(text) {
    if (parseJson(text) !== undefined) return 'json';
    const first = text.trim().split('\n')[0];
    // ego-lint-ignore-next-line: R-SEC-04 (text only: Paste as converts a command into code, nothing runs or is fetched)
    if (/^(\$\s|#!.*\b(?:ba|z)?sh\b|(?:sudo|curl|npm|npx|pnpm|yarn|git|cd|ls|make|docker|echo|export|apt|dnf|brew|pip|cargo|chmod|mkdir|cat|grep)\s)/.test(first))
        return 'bash';
    if (/\bdefmodule\b|\bdefp?\s+\w+[^\n]*\bdo\b|\|>/.test(text)) return 'elixir';
    if (/^package\s+\w+|\bfunc\s+(?:\(\w+\s+\*?\w+\)\s*)?\w*\(|:=|\bfmt\./m.test(text)) return 'go';
    if (/\binterface\s+\w+\s*\{|\btype\s+\w+\s*=|:\s*(?:string|number|boolean|unknown|any)\b|\bas\s+const\b/.test(text))
        return 'ts';
    if (/\b(?:const|let|var)\s+\w+\s*=|\bfunction\b|=>|\brequire\(|\bconsole\.|\bimport\s.+\sfrom\s|\bexport\s/.test(text))
        return 'js';
    return '';
}

export function codeBlock(text) {
    const longestRun = Math.max(0, ...(text.match(/`+/g) ?? []).map(r => r.length));
    const fence = '`'.repeat(Math.max(3, longestRun + 1));
    return `${fence}${guessLanguage(text)}\n${text.replace(/^\n+|\s+$/g, '')}\n${fence}`;
}

export function xmlBlock(text) {
    return `<clipboard>\n${text.replace(/^\n+|\s+$/g, '')}\n</clipboard>`;
}

export function stringLiteral(text) {
    return JSON.stringify(text);
}


function requireJson(text) {
    const json = parseJson(text);
    if (json === undefined) throw new SyntaxError('Clipboard is not JSON');
    return json;
}

export function minify(text) {
    return JSON.stringify(requireJson(text));
}

export function isJsonArray(text) {
    return Array.isArray(parseJson(text));
}

export function jsonLines(text) {
    const json = requireJson(text);
    if (!Array.isArray(json)) throw new TypeError('JSON Lines needs a JSON array');
    return json.map(item => JSON.stringify(item)).join('\n');
}


function words(text) {
    return text.match(WORD) ?? [];
}

const capitalize = w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

export const toCamelCase = text => words(text).map((w, i) => i ? capitalize(w) : w.toLowerCase()).join('');
export const toPascalCase = text => words(text).map(capitalize).join('');
export const toSnakeCase = text => words(text).map(w => w.toLowerCase()).join('_');
export const toKebabCase = text => words(text).map(w => w.toLowerCase()).join('-');
export const toConstantCase = text => words(text).map(w => w.toUpperCase()).join('_');


const singular = name => name.replace(/ies$/i, 'y').replace(/([^s])s$/i, '$1');

function kindOf(value) {
    if (value === null) return 'null';
    if (Array.isArray(value)) return 'array';
    if (typeof value === 'number') return Number.isInteger(value) ? 'integer' : 'number';
    return typeof value;
}

/**
 * Infer the shape of `values` (every observed value of one field) as a union:
 * a list of nodes. Objects merge into one struct registered in `ctx`.
 */
function infer(values, name, ctx) {
    const kinds = [...new Set(values.map(kindOf))];
    return kinds.map(k => {
        if (k === 'object') return {k, struct: buildStruct(values.filter(v => kindOf(v) === 'object'), name, ctx)};
        if (k === 'array') {
            const elem = singular(name) === name ? `${name}Item` : singular(name);
            return {k, of: infer(values.filter(Array.isArray).flat(), elem, ctx)};
        }
        return {k};
    });
}

function buildStruct(objects, name, ctx) {
    const base = toPascalCase(name) || 'Item';
    let unique = base;
    for (let n = 2; ctx.names.has(unique); n++) unique = `${base}${n}`;
    ctx.names.add(unique);
    const struct = {name: unique, fields: []};
    ctx.structs.push(struct);
    const keys = [...new Set(objects.flatMap(Object.keys))];
    for (const key of keys) {
        const seen = objects.filter(o => key in o).map(o => o[key]);
        struct.fields.push({key, optional: seen.length < objects.length, type: infer(seen, key, ctx)});
    }
    return struct;
}

/** Infer the root; returns the root union plus every struct, root first. */
function inferRoot(json) {
    const ctx = {structs: [], names: new Set()};
    const type = infer([json], 'Root', ctx);
    return {type, structs: ctx.structs};
}

function tsType(union) {
    const parts = [...new Set(union.map(n => {
        if (n.k === 'object') return n.struct.name;
        if (n.k === 'array') {
            const elem = tsType(n.of);
            return elem.includes(' | ') ? `(${elem})[]` : `${elem}[]`;
        }
        return n.k === 'integer' ? 'number' : n.k;
    }))];
    return parts.length ? parts.join(' | ') : 'unknown';
}

const tsKey = key => /^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key);

export function tsInterfaces(text) {
    const {type, structs} = inferRoot(requireJson(text));
    const blocks = structs.map(s => {
        const fields = s.fields.map(f => `  ${tsKey(f.key)}${f.optional ? '?' : ''}: ${tsType(f.type)};`);
        return `export interface ${s.name} {\n${fields.join('\n')}\n}`;
    });
    if (type[0].k !== 'object') blocks.unshift(`export type Root = ${tsType(type)};`);
    return blocks.join('\n\n');
}

function goName(key) {
    const name = words(key).map(w => ACRONYMS.has(w.toUpperCase()) ? w.toUpperCase() : capitalize(w)).join('');
    return !name || /^\d/.test(name) ? `F${name}` : name;
}

function goType(union) {
    const kinds = [...new Set(union.filter(n => n.k !== 'null').map(n => n.k))];
    if (kinds.length === 2 && kinds.includes('integer') && kinds.includes('number')) return 'float64';
    if (kinds.length !== 1) return 'any';
    const node = union.find(n => n.k === kinds[0]);
    switch (node.k) {
        case 'object': return node.struct.name;
        case 'array': return `[]${goType(node.of)}`;
        case 'integer': return 'int';
        case 'number': return 'float64';
        case 'boolean': return 'bool';
        default: return 'string';
    }
}

export function goStruct(text) {
    const {type, structs} = inferRoot(requireJson(text));
    const blocks = structs.map(s => {
        const rows = s.fields.map(f => [
            goName(f.key), goType(f.type), `\`json:"${f.key}${f.optional ? ',omitempty' : ''}"\``]);
        const nameW = Math.max(0, ...rows.map(r => r[0].length));
        const typeW = Math.max(0, ...rows.map(r => r[1].length));
        const lines = rows.map(([n, t, tag]) => `\t${n.padEnd(nameW)} ${t.padEnd(typeW)} ${tag}`);
        return `type ${s.name} struct {\n${lines.join('\n')}\n}`;
    });
    if (type[0].k !== 'object') blocks.unshift(`type Root ${goType(type)}`);
    return blocks.join('\n\n');
}


export function base64Encode(text) {
    const bytes = new TextEncoder().encode(text);
    let out = '';
    for (let i = 0; i < bytes.length; i += 3) {
        const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
        out += B64[n >> 18] + B64[(n >> 12) & 63] +
            (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') +
            (i + 2 < bytes.length ? B64[n & 63] : '=');
    }
    return out;
}

/** Throws on characters outside the Base64 alphabet or bytes that are not UTF-8. */
export function base64Decode(text) {
    const bytes = [];
    let acc = 0;
    let bits = 0;
    for (const c of text.replace(/\s+/g, '').replace(/=+$/, '')) {
        const v = B64.indexOf(c);
        if (v < 0) throw new SyntaxError('Invalid Base64');
        acc = (acc << 6) | v;
        bits += 6;
        if (bits >= 8) {
            bits -= 8;
            bytes.push((acc >> bits) & 255);
            acc &= (1 << bits) - 1;
        }
    }
    return new TextDecoder('utf-8', {fatal: true}).decode(Uint8Array.from(bytes));
}

/** True when the clipboard is Base64 that decodes to readable UTF-8 text. */
export function isBase64(text) {
    const s = text.trim();
    if (!/^[A-Za-z0-9+/]{4,}={0,2}$/.test(s) || s.length % 4) return false;
    try {
        return !/[\x00-\x08\x0e-\x1f]/.test(base64Decode(s));
    } catch {
        return false;
    }
}

/** Decodes Base64 text, otherwise encodes. */
export function base64(text) {
    return isBase64(text) ? base64Decode(text) : base64Encode(text);
}

export function isUrlEncoded(text) {
    if (!/%[0-9A-Fa-f]{2}/.test(text)) return false;
    try {
        decodeURIComponent(text);
        return true;
    } catch {
        return false;
    }
}

/** Decodes percent-encoded text, otherwise encodes. */
export function urlCodec(text) {
    return isUrlEncoded(text) ? decodeURIComponent(text) : encodeURIComponent(text);
}


function shellSplit(command) {
    const args = [];
    let cur = '';
    let inArg = false;
    let quote = '';
    const s = command.replace(/\\\r?\n/g, ' ');
    for (let i = 0; i < s.length; i++) {
        const c = s[i];
        if (quote === "'") {
            if (c === "'") quote = ''; else cur += c;
        } else if (c === '\\' && i + 1 < s.length && (quote === '' || '"\\$`'.includes(s[i + 1]))) {
            cur += s[++i];
        } else if (quote === '"') {
            if (c === '"') quote = ''; else cur += c;
        } else if (c === '"' || c === "'") {
            quote = c;
            inArg = true;
        } else if (/\s/.test(c)) {
            if (inArg || cur) args.push(cur);
            cur = '';
            inArg = false;
        } else cur += c;
    }
    if (inArg || cur) args.push(cur);
    return args;
}

const DATA_FLAGS = new Set(['-d', '--data', '--data-raw', '--data-binary', '--data-ascii']);

export function curlToFetch(text) {
    const args = shellSplit(text.trim());
    if (args[0] !== 'curl') throw new SyntaxError('Clipboard is not a curl command');
    let method = '';
    let url = '';
    const headers = [];
    const data = [];
    for (let i = 1; i < args.length; i++) {
        const a = args[i];
        if (a === '-X' || a === '--request') method = args[++i] ?? '';
        else if (a === '-H' || a === '--header') headers.push(args[++i] ?? '');
        else if (DATA_FLAGS.has(a)) data.push(args[++i] ?? '');
        else if (a === '-u' || a === '--user') headers.push(`Authorization: Basic ${base64Encode(args[++i] ?? '')}`);
        else if (a === '--url') url = args[++i] ?? '';
        else if (!a.startsWith('-') && !url) url = a;
    }
    // ego-lint-ignore-next-line: R-SEC-21 (text only: Paste as converts a command into code, nothing runs or is fetched)
    if (!url) throw new SyntaxError('curl command has no URL');

    const body = data.join('&');
    const options = [`  method: ${JSON.stringify((method || (body ? 'POST' : 'GET')).toUpperCase())},`];
    if (headers.length) {
        const entries = headers.map(h => {
            const at = h.indexOf(':');
            return `    ${JSON.stringify(h.slice(0, at).trim())}: ${JSON.stringify(h.slice(at + 1).trim())},`;
        });
        options.push(`  headers: {\n${entries.join('\n')}\n  },`);
    }
    if (body) {
        const json = parseJson(body);
        const literal = json === undefined
            ? JSON.stringify(body)
            : `JSON.stringify(${JSON.stringify(json, null, 2).replace(/\n/g, '\n  ')})`;
        options.push(`  body: ${literal},`);
    }
    // ego-lint-ignore-next-line: R-WEB-03 (text only: Paste as converts a command into code, nothing runs or is fetched)
    return `const response = await fetch(${JSON.stringify(url)}, {\n${options.join('\n')}\n});`;
}


function requireTable(text) {
    const rows = tableRows(text.trim());
    if (!rows) throw new SyntaxError('Clipboard is not a CSV or TSV table');
    return rows;
}

export function markdownTable(text) {
    const [header, ...rows] = requireTable(text);
    const line = cells => `| ${cells.map(c => c.replace(/\|/g, '\\|')).join(' | ')} |`;
    return [line(header), line(header.map(() => '---')), ...rows.map(line)].join('\n');
}

function coerce(value) {
    if (value === 'true') return true;
    if (value === 'false') return false;
    const n = Number(value);
    return /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) && Math.abs(n) <= Number.MAX_SAFE_INTEGER ? n : value;
}

export function jsonRows(text) {
    const [header, ...rows] = requireTable(text);
    const objects = rows.map(r => Object.fromEntries(header.map((key, i) => [key, coerce(r[i])])));
    return JSON.stringify(objects, null, 2);
}

export function linesArray(text) {
    const lines = text.split(/\r?\n/).map(l => l.trimEnd()).filter(l => l.trim());
    return JSON.stringify(lines, null, 2);
}


const isMultiline = text => text.trim().includes('\n');

const TRANSFORMS = {
    plain: {label: 'Plain text', apply: plainText},
    format: {label: 'Format and paste', apply: format},
    codeBlock: {label: 'Markdown code block', apply: codeBlock},
    xmlBlock: {label: 'XML-tagged block', apply: xmlBlock},
    mask: {label: 'Mask secrets', apply: maskSecrets},
    stringLiteral: {label: 'String literal', apply: stringLiteral},
    tsInterfaces: {label: 'TypeScript interfaces', apply: tsInterfaces},
    goStruct: {label: 'Go struct', apply: goStruct},
    minify: {label: 'Minified JSON', apply: minify},
    jsonLines: {label: 'JSON Lines', apply: jsonLines, when: isJsonArray},
    base64: {label: t => isBase64(t) ? 'Base64 decode' : 'Base64 encode', apply: base64},
    urlCodec: {label: t => isUrlEncoded(t) ? 'URL decode' : 'URL encode', apply: urlCodec},
    // ego-lint-ignore-next-line: R-WEB-03 (text only: Paste as converts a command into code, nothing runs or is fetched)
    fetch: {label: 'fetch() call', apply: curlToFetch},
    markdownTable: {label: 'Markdown table', apply: markdownTable},
    jsonRows: {label: 'JSON array of objects', apply: jsonRows},
    linesArray: {label: 'JSON array of lines', apply: linesArray, when: isMultiline},
};

const RANKING = {
    json: ['format', 'tsInterfaces', 'goStruct', 'minify', 'jsonLines', 'codeBlock', 'stringLiteral', 'base64'],
    curl: ['fetch', 'mask', 'codeBlock', 'stringLiteral', 'base64', 'plain'],
    table: ['markdownTable', 'jsonRows', 'codeBlock', 'plain', 'stringLiteral', 'xmlBlock'],
    identifier: ['plain', 'stringLiteral', 'base64', 'urlCodec', 'codeBlock', 'xmlBlock'],
    text: ['plain', 'format', 'codeBlock', 'xmlBlock', 'linesArray', 'stringLiteral', 'mask'],
};

/**
 * Up to six ranked transforms for the clipboard. When secrets are present,
 * "Mask secrets" goes first for plain text and second for every other type.
 * @returns {{id: string, label: string, shortcut: string, apply: () => string}[]}
 */
export function suggest(text) {
    const type = detect(text);
    let ids = RANKING[type].filter(id => TRANSFORMS[id].when?.(text) ?? true);
    if (hasSecrets(text)) {
        ids = ids.filter(id => id !== 'mask');
        ids.splice(type === 'text' ? 0 : 1, 0, 'mask');
    }
    return ids.slice(0, 6).map((id, i) => {
        const {label, apply} = TRANSFORMS[id];
        return {
            id,
            label: typeof label === 'function' ? label(text) : label,
            shortcut: `Ctrl+${i + 1}`,
            apply: () => apply(text),
        };
    });
}

const CASES = [
    {id: 'camelCase', label: 'camelCase', convert: toCamelCase},
    {id: 'pascalCase', label: 'PascalCase', convert: toPascalCase},
    {id: 'snakeCase', label: 'snake_case', convert: toSnakeCase},
    {id: 'kebabCase', label: 'kebab-case', convert: toKebabCase},
    {id: 'constantCase', label: 'CONSTANT_CASE', convert: toConstantCase},
];

/** The Case row: only for single identifiers and short single-line text. */
export function caseOptions(text) {
    const type = detect(text);
    const short = type === 'text' && !isMultiline(text) && text.trim().length <= 40;
    if ((type !== 'identifier' && !short) || !words(text).length) return [];
    return CASES.map(({id, label, convert}) => ({id, label, apply: () => convert(text)}));
}


export function tokenEstimate(text) {
    return Math.ceil(text.length / 4);
}

export function sizeLabel(text) {
    const bytes = new TextEncoder().encode(text).length;
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${Number((bytes / 1024).toFixed(1))} KB`;
    return `${Number((bytes / 1024 / 1024).toFixed(1))} MB`;
}
