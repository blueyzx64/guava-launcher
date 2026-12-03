/**
 * Signals on windows, kept per window: `watch(w, {signal: handler})` connects them once; they are disconnected when the window is
 * unmanaged (after `onGone`), on `forget(w)`, or on `clear()`.
 */
export class WindowSignals {
    /** @param {{onGone?: (w) => void}} o onGone: the window went away (unmanaged), after its signals were dropped */
    constructor({onGone = null} = {}) {
        this._ids = new Map();
        this._onGone = onGone;
    }

    has(w) { return this._ids.has(w); }

    get windows() { return [...this._ids.keys()]; }

    watch(w, handlers) {
        if (!w || this._ids.has(w)) return false;
        const ids = Object.entries(handlers).map(([sig, fn]) => w.connect(sig, fn));
        ids.push(w.connect('unmanaged', () => { this.forget(w); this._onGone?.(w); }));
        this._ids.set(w, ids);
        return true;
    }

    forget(w) {
        const ids = this._ids.get(w);
        if (!ids) return;
        this._ids.delete(w);
        // A window object can be finalised already when a module lets go late: nothing is left to disconnect then
        for (const id of ids) { try { w.disconnect(id); } catch { /* finalised */ } }
    }

    clear() { for (const w of this.windows) this.forget(w); }
}
