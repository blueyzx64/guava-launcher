import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Clutter from 'gi://Clutter';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ICON, TOOL_COLORS} from '../model/icons.js';
import {dragKind, isImagePath, nearIsland, parseUriList, previewText, refineFiles} from '../model/cues.js';
import {PILL} from '../model/pillTokens.js';

const CUE_MS = PILL.stack.cue.ms;
import {showInFiles} from './pages.js';

Gio._promisify(Meta.Selection.prototype, 'transfer_async', 'transfer_finish');
Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(Gio.File.prototype, 'enumerate_children_async', 'enumerate_children_finish');
Gio._promisify(Gio.FileEnumerator.prototype, 'next_files_async', 'next_files_finish');
Gio._promisify(Gio.File.prototype, 'delete_async', 'delete_finish');

const DROP_DIR = () => GLib.build_filenamev([GLib.get_user_cache_dir(), 'guava-launcher']);
const DROP_KEEP_S = 3600; // a dragged picture's copy lives an hour (long enough for any action on its card)

const MAX_BYTES = 32 * 1024 * 1024;

/**
 * Contextual cues: the island offers what fits what the user is doing.
 * - Text dragged toward the island: Paste as, Search for it, Copy.
 * - A picture (or a picture file) dragged toward it: Extract text, Show in Files, Pick a colour.
 * - Files: Show in Files, Copy path. Links: Open, Copy link.
 * - A screenshot just taken: Extract text, Show in Files, Pick a colour.
 * The drag's data is read from the DND selection while the drag is still on (Shell never gets the drop itself), so the card is ready
 * as the pointer arrives. A cue is a card of the stack under the pill: up to three round buttons; it stays a while after the drop
 * and folds away with the stack when it is not used.
 */
export class Cues {
    /** @param {{disposer:object, panels:()=>object, feed:()=>object|null, services:object}} o feed: the pill's event feed */
    constructor({disposer, panels, feed, services}) {
        this._panels = panels;
        this._feed = feed;
        this._services = services;
        this._drag = null;
        const dnd = global.backend.get_dnd?.();
        if (dnd) {
            disposer.connect(dnd, 'dnd-enter', () => this._enter());
            disposer.connect(dnd, 'dnd-position-change', (_d, x, y) => this._move(x, y));
            disposer.connect(dnd, 'dnd-leave', () => this._leave());
        }
        const ui = Main.screenshotUI;
        if (ui) disposer.connect(ui, 'screenshot-taken', (_ui, file) => this._screenshot(file));
        disposer.add(() => { this._drag?.cancel.cancel(); this._drag = null; });
        // The drag icons' layer goes on top once now, while idle (restacking uiGroup at the first drag's start cost a stall)
        const fb = global.compositor?.get_feedback_group?.();
        let raise = GLib.timeout_add(GLib.PRIORITY_LOW, 3000, () => { raise = 0; if (fb?.get_parent()) fb.get_parent().set_child_above_sibling(fb, null); return GLib.SOURCE_REMOVE; });
        disposer.add(() => { if (raise) GLib.Source.remove(raise); });
        this._sweep = new Gio.Cancellable();
        disposer.add(() => this._sweep.cancel());
        this._sweepDrops().catch(() => {});
    }

    _enter() {
        const mimes = global.display.get_selection().get_mimetypes(Meta.SelectionType.SELECTION_DND) ?? [];
        const {kind, mime} = dragKind(mimes);
        // The dragged picture or text draws above the island and its cards: the drag icons live in the
        // compositor's feedback group, which the Shell puts in uiGroup before any top chrome is added
        const fb = global.compositor?.get_feedback_group?.();
        if (fb?.get_parent() && fb.get_parent().get_last_child() !== fb) fb.get_parent().set_child_above_sibling(fb, null);
        this._drag?.cancel.cancel();
        this._drag = kind ? {kind, mime, cancel: new Gio.Cancellable(), shown: false, reading: false} : null;
    }

    _move(x, y) {
        const d = this._drag;
        if (d?.shown) this._feed()?.dragOver(x, y);
        if (!d || d.shown || d.reading) return;
        const m = Main.layoutManager.primaryMonitor;
        if (!m || !nearIsland(x - m.x, y - m.y, {cx: m.width / 2, top: PILL.top})) return;
        d.reading = true;
        this._read(d).then(cue => {
            d.reading = false;
            if (!cue || this._drag !== d) return;
            d.shown = this.show(cue);
        }).catch(e => {
            d.reading = false;
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) console.warn(`guava-launcher: cue: ${e}`);
        });
    }

    _leave() {
        // Released over a cue's button: its action runs. The Shell's
        // actors are no drop target for a Wayland client, so the drag ends here as cancelled; a held button means Esc cancelled it.
        if (this._drag?.shown) {
            const [, , mods] = global.get_pointer();
            this._feed()?.dragEnd(!(mods & Clutter.ModifierType.BUTTON1_MASK));
        }
        this._drag?.cancel.cancel();
        this._drag = null;
    }

    async _bytes(d) {
        const out = Gio.MemoryOutputStream.new_resizable();
        await global.display.get_selection().transfer_async(Meta.SelectionType.SELECTION_DND, d.mime, -1, out, d.cancel);
        out.close(null);
        const b = out.steal_as_bytes();
        if (b.get_size() > MAX_BYTES) throw new Error('too large');
        return b;
    }

    async _read(d) {
        const b = await this._bytes(d);
        if (d.kind === 'image') {
            // Named by its content, so dragging the same picture again reuses one file; written off the main loop; old ones are
            // swept at the next start
            const dir = DROP_DIR();
            GLib.mkdir_with_parents(dir, 0o700);
            const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.MD5, b);
            const file = Gio.File.new_for_path(GLib.build_filenamev([dir, `drop-${hash}.${d.mime.split('/')[1]}`]));
            if (!file.query_exists(null)) await file.replace_contents_bytes_async(b, null, false, Gio.FileCreateFlags.PRIVATE, d.cancel);
            return this._imageCue('Picture', 'Dragged picture', file.get_path(), false);
        }
        const str = new TextDecoder().decode(b.toArray()).replace(/\0+$/, '');
        if (d.kind === 'text') return this.textCue(str);
        const uris = parseUriList(str);
        switch (refineFiles(uris)) {
        case 'imageFile': return this._imageCue('Picture', decodeURIComponent(uris[0].split('/').pop()), Gio.File.new_for_uri(uris[0]).get_path(), false, uris[0]);
        case 'link': return {title: uris.length > 1 ? `${uris.length} links` : 'Link', detail: previewText(uris[0]), icon: ICON.forward, tint: '#0a84ff', actions: [
            {label: 'Open', glyph: ICON.forward, run: () => Gio.AppInfo.launch_default_for_uri(uris[0], global.create_app_launch_context(global.get_current_time(), -1))},
            {label: uris.length > 1 ? 'Copy links' : 'Copy link', glyph: ICON.paste, run: () => this._copy(uris.join('\n'))},
        ]};
        default: {
            const paths = uris.map(u => (u.startsWith('file://') ? Gio.File.new_for_uri(u).get_path() : u));
            if (!paths.length) return null;
            return {title: paths.length > 1 ? `${paths.length} files` : 'File', detail: previewText(paths.map(p => p.split('/').pop()).join(', ')), icon: ICON.file, actions: [
                {label: 'Show in Files', glyph: ICON.file, run: () => showInFiles(uris[0])},
                {label: paths.length > 1 ? 'Copy paths' : 'Copy path', glyph: ICON.paste, run: () => this._copy(paths.join('\n'))},
            ]};
        }
        }
    }

    /** Dragged pictures' copies older than an hour go (asynchronously, at start). */
    async _sweepDrops() {
        const dir = Gio.File.new_for_path(DROP_DIR());
        if (!dir.query_exists(null)) return;
        const en = await dir.enumerate_children_async('standard::name,time::modified', Gio.FileQueryInfoFlags.NONE, GLib.PRIORITY_LOW, this._sweep);
        const old = GLib.get_real_time() / 1e6 - DROP_KEEP_S;
        for (;;) {
            const infos = await en.next_files_async(50, GLib.PRIORITY_LOW, this._sweep);
            if (!infos.length) break;
            for (const i of infos) {
                if (!i.get_name().startsWith('drop-') || i.get_attribute_uint64('time::modified') > old) continue;
                await dir.get_child(i.get_name()).delete_async(GLib.PRIORITY_LOW, this._sweep).catch(() => {});
            }
        }
    }

    /** Text: Paste as with it, search for it, copy it. */
    textCue(str) {
        if (!str.trim()) return null;
        return {title: 'Text', detail: previewText(str), icon: ICON.paste, tint: TOOL_COLORS.paste, actions: [
            {label: 'Paste as…', glyph: ICON.paste, run: () => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { this._panels()?.openPaste(str); return GLib.SOURCE_REMOVE; })},
            {label: 'Search for it', glyph: ICON.search, run: () => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { this._panels()?.openSearch(str.trim().slice(0, 80)); return GLib.SOURCE_REMOVE; })},
            {label: 'Copy', glyph: ICON.check, run: () => this._copy(str)},
        ]};
    }

    _imageCue(title, detail, path, ours, uri = null) {
        const tools = this._services.tools;
        const actions = [{label: 'Extract text (OCR)', glyph: ICON.ocr, run: () => tools.ocr.readFile(path, {remove: ours})}];
        if (uri) actions.push({label: 'Show in Files', glyph: ICON.file, run: () => showInFiles(uri)});
        // The picture's own colours, in a card of the island; the screen picker stays in the tools
        actions.push({label: 'Pick a colour', glyph: ICON.color, run: () => GLib.idle_add(GLib.PRIORITY_DEFAULT, () => { this._panels()?.openImagePick(path); return GLib.SOURCE_REMOVE; })});
        return {title, detail, icon: ICON.ocr, tint: TOOL_COLORS.ocr, actions};
    }

    /** The cue goes on the stack under the pill. @returns {boolean} shown */
    show(cue, ms = CUE_MS) {
        const feed = this._feed();
        if (!cue || !feed) return false;
        feed.cue({...cue, ms});
        return true;
    }

    _screenshot(file) {
        const path = file?.get_path?.();
        if (!path || !isImagePath(path)) return;
        // The screenshot's own card carries these, never a card of its own
        const cue = this._imageCue('Screenshot taken', path.split('/').pop(), path, false, file.get_uri());
        cue.actions.push({label: 'Move to Trash', glyph: ICON.trash, run: () => this._trash(file)});
        this.show({...cue, forShot: true});
    }

    /** A screenshot that was not wanted: to the Trash, where it can still be brought back. */
    _trash(file) {
        file.trash_async(GLib.PRIORITY_DEFAULT, null, (f, res) => {
            try {
                f.trash_finish(res);
                this._services.toast?.('Moved to Trash');
            } catch (e) {
                console.warn(`guava-launcher: trash ${f.get_path()}: ${e.message}`);
                this._services.toast?.('Could not move it to the Trash');
            }
        });
    }

    _copy(t) {
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, t);
        this._services.toast?.('Copied');
    }
}
