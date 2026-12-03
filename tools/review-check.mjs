// Static checks for what the extensions.gnome.org review rejects (gjs.guide/extensions/review-guidelines.html), run over src/.
// Heuristic but strict: every hit names its file and line. Exit 1 on any error.
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(process.argv[2] ?? 'src');
const files = [];
const walk = d => { for (const e of fs.readdirSync(d, {withFileTypes: true})) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p); } };
walk(root);
const errs = [], warns = [];
const rel = f => path.relative(process.cwd(), f);
for (const f of files) {
    const src = fs.readFileSync(f, 'utf8'), lines = src.split('\n');
    const prefs = /prefs\.js$|\/prefs\//.test(f);
    lines.forEach((l, i) => {
        const at = `${rel(f)}:${i + 1}`;
        const code = l.replace(/\/\/.*$/, '');
        if (!prefs && /from 'gi:\/\/(Gtk|Gdk|Adw)'/.test(code)) errs.push(`${at}: GTK/Gdk/Adw imported in the Shell process`);
        if (prefs && /resource:\/\/\/org\/gnome\/shell\/ui\//.test(code)) errs.push(`${at}: prefs import Shell UI modules`);
        if (/imports\.(lang|mainloop|bytearray)\b|imports\.gi\./.test(code)) errs.push(`${at}: legacy imports (Lang, Mainloop, ByteArray, imports.gi)`);
        if (/\beval\(|new Function\(/.test(code)) errs.push(`${at}: eval / new Function`);
        if (/spawn_(command_line_)?sync|spawn_sync\(/.test(code)) errs.push(`${at}: synchronous spawn blocks the Shell`);
        if (/\.(load_contents|replace_contents|query_info|enumerate_children)\(/.test(code) && !/_async\(/.test(code)) warns.push(`${at}: synchronous file I/O on the main loop`);
        // a source id that is thrown away cannot be removed in disable()
        if (/(GLib\.)?(timeout_add|timeout_add_seconds|idle_add)\(/.test(code) && !/=\s*[^=]*(timeout_add|idle_add)|return\s+GLib\.|\(\s*GLib\.(timeout_add|idle_add)|=>\s*GLib\.(timeout_add|idle_add)|\.add\(GLib|push\(GLib|set\([^)]*GLib\.(timeout_add|idle_add)/.test(code))
            warns.push(`${at}: a timeout/idle source id not kept`);
        if (/\bconsole\.log\(|\blog\(/.test(code)) warns.push(`${at}: console.log (reviewers ask for no debug logging)`);
        if (/\bvar\s/.test(code)) warns.push(`${at}: var`);
    });
}
// extension.js: the enable/disable pair, nothing built at import or in the constructor
const ext = path.join(root, 'extension.js');
if (fs.existsSync(ext)) {
    const s = fs.readFileSync(ext, 'utf8');
    if (!/\benable\(\)/.test(s) || !/\bdisable\(\)/.test(s)) errs.push('extension.js: enable() and disable() both needed');
    const ctor = s.match(/constructor\([^)]*\)\s*\{([\s\S]*?)\n    \}/);
    if (ctor && /new (St|Clutter|Gio\.Settings|Meta)\./.test(ctor[1])) errs.push('extension.js: objects made in the constructor (make them in enable)');
}
const meta = JSON.parse(fs.readFileSync(path.join(root, 'metadata.json'), 'utf8'));
for (const k of ['uuid', 'name', 'description', 'shell-version', 'url']) if (!meta[k]) errs.push(`metadata.json: ${k} missing`);
if (meta['session-modes']?.includes('unlock-dialog')) warns.push('metadata.json: unlock-dialog session mode (needs a reason for review)');
for (const v of meta['shell-version'] ?? []) if (!/^\d+$/.test(v)) errs.push(`metadata.json: shell-version ${v} is not a stable major`);
console.log(`review-check: ${files.length} files, ${errs.length} errors, ${warns.length} warnings`);
for (const e of errs) console.log(`ERROR ${e}`);
for (const w of warns) console.log(`warn  ${w}`);
process.exit(errs.length ? 1 : 0);
