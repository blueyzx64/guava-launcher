import Clutter from 'gi://Clutter';

/**
 * While `holding()` (a tool's modal grab is up and its overlay shown), the keyboard stays on `actor`: anything that moves the key focus
 * out (an island closing late, a popup restoring the focus it had) gives it straight back, so Escape always reaches the tool.
 * Returns {remove(), thief} (the last actor that took it).
 *
 * Only the newest holder keeps the keys: two tools up at once each taking the focus back from the other would spin the Shell.
 */
const keepers = [];
let id = 0, busy = false;

function onFocus() {
    if (busy) return;
    const k = keepers.findLast(x => x.holding() && x.actor.mapped);
    if (!k) return;
    const f = global.stage.get_key_focus();
    if (f && k.actor.contains(f)) return;
    k.r.thief = f ? (f.name || f.style_class || f.constructor.$gtype.name) : 'none';
    busy = true;
    try { k.actor.grab_key_focus(); } finally { busy = false; }
}

export function keepKeys(actor, holding) {
    const k = {actor, holding, r: null};
    k.r = {thief: null, remove() {
        const i = keepers.indexOf(k);
        if (i >= 0) keepers.splice(i, 1);
        if (!keepers.length && id) { global.stage.disconnect(id); id = 0; }
    }};
    keepers.push(k);
    if (!id) id = global.stage.connect('notify::key-focus', onFocus);
    return k.r;
}

/**
 * Escape cancels a tool that is still starting (its capture takes a moment, up to a second or more without a GPU): until `cancel`
 * runs or the returned function is called, an Escape the Shell sees calls `cancel`.
 */
export function escapeCancels(cancel) {
    let id = global.stage.connect('captured-event', (_s, ev) => {
        if (ev.type() !== Clutter.EventType.KEY_PRESS || ev.get_key_symbol() !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
        off();
        cancel();
        return Clutter.EVENT_STOP;
    });
    const off = () => { if (id) { global.stage.disconnect(id); id = 0; } };
    return off;
}
