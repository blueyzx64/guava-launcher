/**
 * Caps Lock on or off, from the seat's keymap (the same public API GNOME's CapsLockWarning uses; GNOME 50 and 51). It tells the pill
 * through `feed`; `push()` sends the current state (the pill was just built, or Caps Lock was already on at login).
 */
export class CapsSource {
    /** @param {{disposer, actor: import('gi://Clutter').Actor, feed: () => object|null}} o actor: any actor on the stage (it names the backend) */
    constructor({disposer, actor, feed}) {
        this._feed = feed;
        const seat = actor.get_context().get_backend().get_default_seat();
        this._keymap = seat.get_keymap?.() ?? null;
        if (!this._keymap) { console.warn('guava-launcher: the seat has no keymap; no Caps Lock circle'); return; }
        disposer.connect(this._keymap, 'state-changed', () => this.push());
    }

    get on() { return Boolean(this._keymap?.get_caps_lock_state()); }

    push() { if (this._keymap) this._feed()?.caps(this.on); }
}
