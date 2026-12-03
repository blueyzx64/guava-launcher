/**
 * Collects everything an extension part creates (signals, sources, actors, callbacks) and
 * releases it newest-first. One per part; call dispose() from disable().
 * Pure JS: GLib/GObject specifics are injected so it can be unit-tested.
 */
export class Disposer {
    /** @param {{removeSource?: (id:number)=>void}} o removeSource must tolerate ids that already ended */
    constructor({removeSource} = {}) {
        this._fns = [];
        this._removeSource = removeSource ?? (() => {});
    }

    add(fn) { this._fns.push(fn); return fn; }

    connect(obj, signal, handler) {
        const id = obj.connect(signal, handler);
        // An actor destroyed before dispose has nothing left to disconnect (touching it logs a critical)
        let gone = false, watch = 0;
        if (signal !== 'destroy' && typeof obj.destroy === 'function') {
            try { watch = obj.connect('destroy', () => { gone = true; }); } catch { /* not an actor */ }
        }
        // Both handlers go, so long-lived actors do not collect one destroy watch per enable
        this.add(() => {
            if (gone) return;
            try { obj.disconnect(id); if (watch) obj.disconnect(watch); } catch { /* object already finalised */ }
        });
        return id;
    }

    /** Register a GLib source id; it is removed on dispose unless it already ended. */
    source(id) {
        this.add(() => this._removeSource(id));
        return id;
    }

    actor(a) {
        this.add(() => a.destroy());
        return a;
    }

    dispose() {
        const fns = this._fns.splice(0).reverse();
        for (const f of fns) {
            try { f(); } catch (e) { console.error(`guava-launcher: dispose failed: ${e}\n${e?.stack ?? ""}`); }
        }
    }
}
