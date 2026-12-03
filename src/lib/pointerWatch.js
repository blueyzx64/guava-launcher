import GLib from 'gi://GLib';

/**
 * Calls `fn(x, y)` when the pointer has moved, looked at every `ms`. GNOME Shell's own ui/pointerWatcher.js did this until 51.1
 * removed it; this works the same on every version. Returns {remove()}.
 */
export function watchPointer(ms, fn) {
    let [lx, ly] = global.get_pointer();
    let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
        const [x, y] = global.get_pointer();
        if (x !== lx || y !== ly) { lx = x; ly = y; fn(x, y); }
        return GLib.SOURCE_CONTINUE;
    });
    return {remove() { if (id) { GLib.Source.remove(id); id = 0; } }};
}
