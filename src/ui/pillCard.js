import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {CARD_STATE} from '../model/pillBubbles.js';
import {PILL} from '../model/pillTokens.js';
import {cardPage} from './activityPages.js';
import {onSuperTap} from './widgets.js';

const PARK = -2000;
const M = PILL.morph;

/**
 * The bubble card's shell inside the pill surface. The card's contents are the activity pages (activityPages.js), built when
 * the card opens and destroyed when it has closed (the media page polls once a second while it exists, so none is kept while idle). The
 * holder is one reactive actor of the card's size: it swallows clicks on the card's background and carries the page; per frame it only
 * gets translation, scale and opacity from the morph. A modal grab on the surface's frame (after the first frame of the morph) gives
 * Escape and keeps a press outside on the scrim, which closes the card.
 */
export class PillCard {
    /** @param {import('./pillSurface.js').PillSurface} surface @param {{services: object, onClose: () => void, onBack?: () => void}} o */
    constructor(surface, {services, onClose, onBack = null}) {
        this._s = surface;
        this._services = services;
        this._onClose = onClose;
        this.kind = null;
        this.size = null;
        this.holder = null;
        this.page = null;
        this._grab = null;
        this._grabId = 0;
        this._last = {};
        // The pages call island.back() / collapse() / backLabel; the card closes
        this._island = {backLabel: 'Back to search', back: () => (onBack ?? this._onClose)(), collapse: () => this._onClose(), toast: () => {}, resize: () => {},
            opening: app => services.opening?.(app)};
        this._scrimId = surface.scrim.connect('clicked', () => this._onClose());
    }

    get open() { return this.holder !== null; }

    /** Build the page and mount it parked (opacity 0). @param {string} kind an activity @param {{w,h,r}} size the card */
    show(kind, size) {
        this._unmount();
        this.kind = kind;
        this.size = size;
        const page = cardPage(CARD_STATE[kind], {island: this._island, sz: size, services: this._services});
        const holder = new St.Widget({name: 'guava-pill-card', style_class: 'gl-panel', layout_manager: new Clutter.FixedLayout(), reactive: true, width: size.w, height: size.h,
            opacity: 0, translation_y: PARK});
        holder.set_pivot_point(0.5, 0);
        holder.add_child(page);
        holder.set_position(Math.round(this._s.cx - size.w / 2), PILL.top);
        this._keyId = holder.connect('key-press-event', (_a, ev) => {
            if (ev.get_key_symbol() !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
            this._onClose();
            return Clutter.EVENT_STOP;
        });
        onSuperTap(holder, () => this._services?.superTap?.(), () => this._services?.overviewTap?.());
        this._s.content.add_child(holder);
        this.holder = holder;
        this.page = page;
        this._last = {};
        // A transform on an actor that has no allocation yet makes Clutter warn: the first frame after its allocation draws it
        const id = holder.connect('notify::allocation', () => { holder.disconnect(id); this._last = {}; this._s.refresh(); });
    }

    /** The activity's data changed while the card is open. @returns {boolean} false when the page cannot update itself and must be rebuilt */
    update(data) {
        if (!this.page?.hooks?.update || !data) return false;
        return this.page.hooks.update(data) !== false;
    }

    /** Keyboard and click-away, once the first frame of the morph is out (the grab takes tens of ms). */
    grab() {
        const s = this._s;
        s.scrim.reactive = true; // it stays mapped (ui/pillSurface.js)
        if (this._grab || this._grabId) return;
        this._grabId = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            this._grabId = 0;
            if (!this.holder) return GLib.SOURCE_REMOVE;
            this._grab = Main.pushModal(s.frame, {actionMode: Shell.ActionMode.POPUP}) || null;
            this.holder.grab_key_focus(); // pushModal moves the key focus away
            return GLib.SOURCE_REMOVE;
        });
    }

    release() {
        if (this._grabId) { GLib.Source.remove(this._grabId); this._grabId = 0; }
        if (this._grab) { Main.popModal(this._grab); this._grab = null; }
        this._s.scrim.reactive = false;
    }

    /** Per frame: the card rides the shape (translation, scale, opacity) `m` = morphFrame, `cc` the content-out spring. */
    apply(v, m) {
        const h = this.holder;
        if (!h || !h.has_allocation()) return;
        const out = M.outScale + (1 - M.outScale) * v.cc;
        const sc = Math.round(m.scale * out * 1000) / 1000, op = Math.round(255 * m.opacity * Math.min(1, Math.max(0, v.cc)));
        const tx = Math.round(v.dx * 10) / 10;
        const last = this._last;
        if (last.sc !== sc) { last.sc = sc; h.set_scale(sc, sc); }
        if (last.tx !== tx) { last.tx = tx; h.translation_x = tx; }
        if (last.op !== op) { last.op = op; h.opacity = op; }
        if (last.ty !== 0) { last.ty = 0; h.translation_y = 0; }
    }

    /** Gone: the page and its timers are destroyed. */
    hide() {
        this.release();
        this._unmount();
        this.kind = null;
        this.size = null;
    }

    _unmount() {
        if (!this.holder) return;
        this.holder.disconnect(this._keyId);
        this.holder.destroy();
        this.holder = null;
        this.page = null;
    }

    destroy() {
        this.hide();
        this._s.scrim.disconnect(this._scrimId);
    }
}
