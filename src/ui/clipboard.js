import Clutter from 'gi://Clutter';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {CLIP, addEntry, clearUnpinned, clipKey, clipKind, deserialise, isSecret, isTerminal, isVault, parseCopiedFiles, removeEntry, serialise, setPinned} from '../model/clipHistory.js';

Gio._promisify(Gio.File.prototype, 'replace_contents_bytes_async', 'replace_contents_finish');
Gio._promisify(GdkPixbuf.Pixbuf, 'get_file_info_async', 'get_file_info_finish');

const MAX_BYTES = 32 * 1024 * 1024;
const EXT = {'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/bmp': 'bmp'};

/**
 * The clipboard: every copy or cut (text, a picture, files) goes into a history kept on disk
 * (~/.local/share/guava-launcher/clipboard: history.json and the pictures), newest first, pins on top. A copy made by an app is
 * announced (`onCopy`, the island's copy alert); the Shell's own writes (Guava's tools, a restore after pasting) are kept but not
 * announced. Also: Paste as's read and write, and a synthesised Ctrl+V.
 */
export class ClipboardService {
    /** @param {{disposer:object, onCopy?:(entry:object)=>void}} o */
    constructor({disposer, onCopy = () => {}}) {
        this._clip = St.Clipboard.get_default();
        this._onCopy = onCopy;
        this._listeners = new Set();
        this._seat = global.stage.get_context().get_backend().get_default_seat();
        this._device = this._seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE);
        this._timers = new Set();
        this._dir = GLib.build_filenamev([GLib.get_user_data_dir(), 'guava-launcher', 'clipboard']);
        this._file = GLib.build_filenamev([this._dir, 'history.json']);
        this._list = this._load();
        this._token = 0;
        this._cancel = null;
        const sel = this._sel = global.display.get_selection();
        // Ctrl+C / Ctrl+X (the CLIPBOARD selection; PRIMARY is the mouse selection)
        disposer.connect(sel, 'owner-changed', (_s, type, source) => {
            if (type !== Meta.SelectionType.SELECTION_CLIPBOARD || !source) return;
            const announce = this._announce;
            this._announce = null;
            this._capture(source instanceof Meta.SelectionSourceMemory && !announce, announce);
        });
        disposer.add(() => {
            this._cancel?.cancel();
            for (const id of this._timers) GLib.Source.remove(id);
            this._timers.clear();
            this._focusWait?.();
            // the last save is written at once: nothing runs after teardown
            // An older snapshot still being written must not land over the one written now
            this._saveCancel?.cancel();
            if (this._saveId || this._saving) { if (this._saveId) GLib.Source.remove(this._saveId); this._saveId = 0; this._saveNow(); }
            this._device = null; // the virtual keyboard goes with us (one more per enable otherwise)
        });
    }

    /** The Shell's next write is announced like an app's copy, under `title` (text extracted from the screen). */
    announceNext(title) { this._announce = title; }

    read(cb) { this._clip.get_text(St.ClipboardType.CLIPBOARD, (_c, text) => cb(text ?? '')); }

    write(text) { this._clip.set_text(St.ClipboardType.CLIPBOARD, text); }

    /** Entries, pinned first then newest first: {id, kind: 'text'|'image'|'files', text?, uris?, path?, w?, h?, pinned}. */
    get history() { return this._list; }

    /** The newest text entries' texts (Paste as). */
    get texts() { return this._list.filter(e => e.kind === 'text').map(e => e.text); }

    /** Called with the history whenever it changes. @returns {() => void} disconnect */
    watch(fn) { this._listeners.add(fn); return () => this._listeners.delete(fn); }

    pin(id, on) { this._set(setPinned(this._list, id, on)); }

    remove(id) { const r = removeEntry(this._list, id); this._set(r.list, r.dropped); }

    clear() { const r = clearUnpinned(this._list); this._set(r.list, r.dropped); }

    /** An entry back on the clipboard (it moves to the top as a Shell write: no alert). */
    copyBack(e) {
        if (e.kind === 'text') { this.write(e.text); return; }
        if (e.kind === 'files') {
            this._clip.set_content(St.ClipboardType.CLIPBOARD, 'x-special/gnome-copied-files', new GLib.Bytes(new TextEncoder().encode(`copy\n${e.uris.join('\n')}`)));
            return;
        }
        // Read off the main loop: a large picture would hold up a frame
        Gio.File.new_for_path(e.path).load_bytes_async(null, (f, res) => {
            try {
                this._clip.set_content(St.ClipboardType.CLIPBOARD, e.mime ?? 'image/png', f.load_bytes_finish(res)[0]);
            } catch (err) {
                console.warn(`guava-launcher: clipboard picture ${e.path}: ${err.message}`);
            }
        });
    }

    _set(list, dropped = []) {
        this._list = list;
        for (const d of dropped) {
            if (d.kind === 'image' && d.path && !list.some(x => x.path === d.path)) {
                try { Gio.File.new_for_path(d.path).delete(null); } catch {}
            }
        }
        this._queueSave();
        for (const fn of this._listeners) {
            try { fn(list); } catch (e) { console.warn(`guava-launcher: clipboard listener: ${e.message}`); }
        }
    }

    async _capture(ours, title = null) {
        const token = ++this._token;
        this._cancel?.cancel();
        const cancel = this._cancel = new Gio.Cancellable();
        const mimes = this._sel.get_mimetypes(Meta.SelectionType.SELECTION_CLIPBOARD) ?? [];
        if (isSecret(mimes)) return; // a password manager's copy: neither kept nor shown
        const fw = global.display.focus_window;
        if (fw && isVault(Shell.WindowTracker.get_default().get_window_app(fw)?.get_id() ?? '', fw.get_wm_class() ?? '')) return;
        const {kind, mime} = clipKind(mimes);
        if (!kind) return;
        let entry;
        try {
            const bytes = await this._bytes(mime, cancel);
            if (token !== this._token) return;
            entry = await this._entry(kind, mime, bytes, cancel);
            if (token !== this._token) return;
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) console.warn(`guava-launcher: clipboard read: ${e.message}`);
            return;
        }
        if (!entry) return;
        // An app taking the clipboard back with what it already held (browsers do) is no new copy: no alert
        const again = this._list.length && clipKey(this._list.find(x => !x.pinned) ?? {}) === clipKey(entry) && !title;
        const r = addEntry(this._list, entry);
        this._set(r.list, r.dropped);
        if (!ours && !again) this._onCopy(r.list.find(x => x.id === entry.id) ?? entry, title);
    }

    _bytes(mime, cancel) {
        return new Promise((resolve, reject) => {
            const out = Gio.MemoryOutputStream.new_resizable();
            this._sel.transfer_async(Meta.SelectionType.SELECTION_CLIPBOARD, mime, -1, out, cancel, (s, res) => {
                try {
                    s.transfer_finish(res);
                    out.close(null);
                    const b = out.steal_as_bytes();
                    if (b.get_size() > MAX_BYTES) throw new Error('too large');
                    resolve(b);
                } catch (e) { reject(e); }
            });
        });
    }

    async _entry(kind, mime, bytes, cancel) {
        const id = GLib.uuid_string_random();
        const at = Date.now();
        if (kind === 'text') {
            const text = new TextDecoder().decode(bytes.toArray()).replace(/\0+$/, '');
            if (!text.trim()) return null;
            return {id, kind, text: text.slice(0, CLIP.textMax), at};
        }
        if (kind === 'files') {
            const uris = parseCopiedFiles(new TextDecoder().decode(bytes.toArray()));
            return uris.length ? {id, kind, uris, at} : null;
        }
        // The hash only names the file and finds repeats (MD5 is enough and cheaper); the write and the size read run off the main
        // loop, so a big picture never stalls a frame
        const hash = GLib.compute_checksum_for_bytes(GLib.ChecksumType.MD5, bytes);
        const path = GLib.build_filenamev([this._dir, `${hash}.${EXT[mime] ?? 'png'}`]);
        GLib.mkdir_with_parents(this._dir, 0o700);
        const file = Gio.File.new_for_path(path);
        if (!file.query_exists(null)) await file.replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.PRIVATE, cancel);
        const [, w, h] = await GdkPixbuf.Pixbuf.get_file_info_async(path, cancel);
        return {id, kind, path, hash, mime, w, h, at};
    }

    _load() {
        try {
            const [ok, data] = GLib.file_get_contents(this._file);
            if (!ok) return [];
            return deserialise(new TextDecoder().decode(data)).filter(e => e.kind !== 'image' || GLib.file_test(e.path, GLib.FileTest.EXISTS));
        } catch {
            return [];
        }
    }

    _queueSave() {
        if (this._saveId) return;
        this._saveId = GLib.timeout_add(GLib.PRIORITY_LOW, 500, () => { this._saveId = 0; this._save(); return GLib.SOURCE_REMOVE; });
    }

    /** Written beside the old file and renamed over it, off the main loop and without a disk sync (no frame waits on the disk). */
    async _save() {
        if (this._saving) { this._queueSave(); return; }
        this._saving = true;
        try {
            GLib.mkdir_with_parents(this._dir, 0o700);
            const bytes = new GLib.Bytes(new TextEncoder().encode(serialise(this._list)));
            this._saveCancel = new Gio.Cancellable();
            await Gio.File.new_for_path(this._file).replace_contents_bytes_async(bytes, null, false, Gio.FileCreateFlags.PRIVATE | Gio.FileCreateFlags.REPLACE_DESTINATION, this._saveCancel);
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) console.warn(`guava-launcher: clipboard save: ${e.message}`);
        } finally {
            this._saving = false;
            this._saveCancel = null;
        }
    }

    _saveNow() {
        try {
            GLib.mkdir_with_parents(this._dir, 0o700);
            GLib.file_set_contents_full(this._file, serialise(this._list), GLib.FileSetContentsFlags.NONE, 0o600);
        } catch (e) {
            console.warn(`guava-launcher: clipboard save: ${e.message}`);
        }
    }

    _later(ms, fn) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => { this._timers.delete(id); fn(); return GLib.SOURCE_REMOVE; });
        this._timers.add(id);
    }

    /**
     * Paste `text` into the window that had focus. The text becomes the clipboard and stays there (putting the old
     * clipboard back raced apps that read it late, and lost pictures and files). Once focus is back in the app (or 250 ms at
     * most) and no modifier from a shortcut is still held (a held Super would make it Super+Ctrl+V), Ctrl+V goes out, or
     * Ctrl+Shift+V in a terminal.
     * The caller hides the island first.
     */
    pasteInto(text) {
        this.write(text);
        this._focusWait?.();
        let done = false;
        const go = () => {
            if (done) return;
            done = true;
            this._focusWait?.();
            this._whenKeysUp(() => this._sendPaste());
        };
        const id = global.display.connect('notify::focus-window', () => { if (global.display.focus_window) go(); });
        this._focusWait = () => { global.display.disconnect(id); this._focusWait = null; };
        this._later(250, go);
    }

    /** `fn` once no modifier is held (checked every 30 ms, 1 s at most), 40 ms after focus came back at the earliest. */
    _whenKeysUp(fn, waited = 0) {
        const M = Clutter.ModifierType;
        const held = global.get_pointer()[2] & (M.SHIFT_MASK | M.CONTROL_MASK | M.MOD1_MASK | M.SUPER_MASK | M.MOD4_MASK);
        if (waited >= 40 && (!held || waited >= 1000)) { fn(); return; }
        this._later(waited < 40 ? 40 : 30, () => this._whenKeysUp(fn, waited + (waited < 40 ? 40 : 30)));
    }

    _sendPaste() {
        const t = () => GLib.get_monotonic_time();
        const key = (k, on) => this._device.notify_keyval(t(), k, on ? Clutter.KeyState.PRESSED : Clutter.KeyState.RELEASED);
        const w = global.display.focus_window;
        const app = w ? Shell.WindowTracker.get_default().get_window_app(w) : null;
        const term = isTerminal(app?.get_id() ?? '', w?.get_wm_class() ?? '');
        key(Clutter.KEY_Control_L, true);
        if (term) key(Clutter.KEY_Shift_L, true);
        key(Clutter.KEY_v, true);
        key(Clutter.KEY_v, false);
        if (term) key(Clutter.KEY_Shift_L, false);
        key(Clutter.KEY_Control_L, false);
    }
}
