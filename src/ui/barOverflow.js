import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {pages, reserveHalf} from '../model/barSpace.js';
import {inkMode} from '../model/ink.js';
import {setGlass} from './glass/glassView.js';
import {icon} from './icon.js';

const TURN_MS = 200;
// GNOME's own bar items stay in the bar: only extensions' items go behind the arrow
const GNOME_ROLES = ['activities', 'appMenu', 'dateMenu', 'a11y', 'keyboard', 'dwellClick', 'screenRecording', 'screenSharing', 'quickSettings'];

/** Whether a bar item shows anything: GNOME keeps every item's container shown and hides the indicator inside it. */
const showing = c => c.child?.visible ?? true;
const DRAWER_GAP = 4; // below the bar

/**
 * The middle of the top bar is kept clear for the island (model/barSpace.js): GNOME's centre box is given that width, so the left
 * and right boxes end at its edges. Items that do not fit wait behind an arrow at the side's inner end: by default
 * (bar-overflow 'dropdown') a click opens a drawer under the bar that holds them, the arrow turning over while it is open; with
 * 'pages' they are swapped in place, page by page. The split is made when an app takes the focus or a side's items change, never with
 * the island's state, so it stays put while the island moves. GNOME's own items always stay; only extensions' items move.
 */
export class BarOverflow {
    constructor({disposer, settings}) {
        this._settings = settings;
        this._half = reserveHalf();
        this._idle = 0;
        this._moving = false; // our own moves in and out of the drawer: not a change of the side's items
        this._gone = false; // the bar torn down (the Shell stopping): nothing may touch its boxes again
        this._pressId = 0;
        this._dead = new WeakSet(); // drawer items destroyed by their extension: never touched again
        this._tight = new Set(); // extensions' buttons on the right, drawn closer together
        this._watched = new Map(); // indicator -> its notify::visible handler: an item showing or hiding re-splits the side
        const center = Main.panel._centerBox;
        center.set_width(2 * this._half);
        this._sides = [this._side(Main.panel._leftBox, 'left'), this._side(Main.panel._rightBox, 'right')];
        // Clicks on app windows go to the client and never reach the stage: while a drawer is open, this takes them and closes it
        this._catcher = new St.Widget({reactive: true, visible: false});
        Main.layoutManager.addTopChrome(this._catcher);
        Main.layoutManager.uiGroup.set_child_below_sibling(this._catcher, Main.layoutManager.panelBox);
        this._catcher.connect('button-press-event', () => { for (const s of this._sides) this._close(s); return Clutter.EVENT_STOP; });
        this._catcher.connect('touch-event', () => { for (const s of this._sides) this._close(s); return Clutter.EVENT_STOP; });
        const later = () => this._queue();
        for (const s of this._sides) {
            disposer.connect(s.box, 'child-added', (_b, c) => { if (c !== s.arrow && !this._moving) later(); });
            disposer.connect(s.box, 'child-removed', (_b, c) => {
                if (this._moving) return;
                s.hidden.delete(c);
                if (c !== s.arrow) later();
            });
        }
        disposer.connect(global.display, 'notify::focus-window', later);
        disposer.connect(Main.layoutManager, 'monitors-changed', later);
        disposer.connect(settings, 'changed::bar-overflow', later);
        // The drawer belongs to the bar: it goes when the bar slides away over a window
        const box = Main.layoutManager.panelBox;
        const away = () => { if (box.translation_y < -1 || !box.visible) for (const s of this._sides) this._close(s); };
        disposer.connect(box, 'notify::translation-y', away);
        disposer.connect(box, 'notify::visible', away);
        disposer.add(() => {
            if (this._idle) GLib.Source.remove(this._idle);
            this._idle = 0;
            for (const [a, id] of this._watched) { try { a.disconnect(id); } catch { /* destroyed with its extension */ } }
            this._watched.clear();
            for (const b of this._tight) b.remove_style_class_name?.('gl-bar-tight');
            this._tight.clear();
            if (this._gone) return;
            for (const s of this._sides) this._close(s, false);
            this._gone = true;
            for (const s of this._sides) {
                for (const c of s.hidden) if (c.get_parent() === s.box) c.show();
                s.arrow.destroy();
                Main.layoutManager.removeChrome(s.drawer);
                s.drawer.destroy();
            }
            Main.layoutManager.removeChrome(this._catcher);
            this._catcher.destroy();
            center.set_width(-1);
        });
        this._queue();
    }

    /** Whether the stage point is on an open drawer (it belongs to the bar: the bar stays while the pointer is on it). */
    holds(x, y) {
        return this._sides.some(({drawer: d}) => {
            if (!d.visible || d.opacity === 0) return false;
            const [dx, dy] = d.get_transformed_position(), [w, h] = d.get_transformed_size();
            return x >= dx && x < dx + w && y >= dy && y < dy + h;
        });
    }

    get _dropdown() { return this._settings.get_string('bar-overflow') !== 'pages'; }

    _side(box, where) {
        const glyph = new St.Bin({y_align: Clutter.ActorAlign.CENTER, x_align: Clutter.ActorAlign.CENTER, width: 16, height: 16});
        glyph.set_pivot_point(0.5, 0.5);
        const arrow = new St.Button({style_class: 'panel-button gl-bar-btn gl-bar-more', can_focus: true, reactive: true, visible: false,
            accessible_name: 'More', child: glyph, y_expand: false, y_align: Clutter.ActorAlign.CENTER});
        // a vertical list, like a menu
        const row = new St.BoxLayout({style_class: 'gl-bar-drawer-row', orientation: Clutter.Orientation.VERTICAL, x_expand: true});
        const drawer = new St.Bin({style_class: 'gl-bar-drawer', reactive: true, visible: false, opacity: 0, child: row, x_align: Clutter.ActorAlign.START});
        Main.layoutManager.addTopChrome(drawer);
        const s = {box, where, arrow, glyph, drawer, row, hidden: new Set(), pages: [[]], items: [], page: 0, open: false, moved: [], kind: ''};
        arrow.connect('clicked', () => {
            if (this._dropdown) { if (s.open) this._close(s); else this._open(s); return; }
            s.page = (s.page + 1) % s.pages.length;
            this._show(s);
        });
        arrow.connect('destroy', () => { this._gone = true; });
        if (where === 'left') box.add_child(arrow); else box.insert_child_at_index(arrow, 0);
        return s;
    }

    _queue() {
        if (this._idle || this._gone) return;
        this._idle = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => { this._idle = 0; if (!this._gone) this._split(); return GLib.SOURCE_REMOVE; });
    }

    /** One side's items into pages (outermost first) for the width left of the kept middle. */
    _split() {
        for (const s of this._sides) this._close(s, false);
        const pinned = new Set(GNOME_ROLES.map(r => Main.panel.statusArea[r]?.container).filter(Boolean));
        const side = Math.floor((Main.panel.width - 2 * this._half) / 2);
        for (const s of this._sides) {
            // the arrow stays at the side's inner end
            const kids = s.box.get_children();
            if (s.where === 'left' && kids.at(-1) !== s.arrow) s.box.set_child_above_sibling(s.arrow, null);
            if (s.where === 'right' && kids[0] !== s.arrow) s.box.set_child_below_sibling(s.arrow, null);
            for (const c of [...s.hidden]) if (c.get_parent() !== s.box) s.hidden.delete(c);
            for (const c of s.box.get_children()) this._watch(c);
            const present = s.box.get_children().filter(c => c !== s.arrow && (c.visible || s.hidden.has(c)) && showing(c));
            const fixed = present.filter(c => pinned.has(c));
            const items = present.filter(c => !pinned.has(c));
            if (s.where === 'right') {
                items.reverse();
                for (const c of items) if (c.child?.has_style_class_name?.('panel-button') && !this._tight.has(c.child)) {
                    c.child.add_style_class_name('gl-bar-tight');
                    this._tight.add(c.child);
                    c.child.connect('destroy', b => this._tight.delete(b));
                }
            }
            const width = c => c.get_preferred_width(-1)[1];
            const avail = side - fixed.reduce((a, c) => a + width(c), 0);
            s.items = items;
            s.pages = pages(items.map(width), avail, width(s.arrow));
            s.page = 0;
            this._show(s);
        }
    }

    _watch(c) {
        const ind = c.child;
        if (!ind || this._watched.has(ind)) return;
        this._watched.set(ind, ind.connect('notify::visible', () => { if (!this._moving) this._queue(); }));
        ind.connect('destroy', () => this._watched.delete(ind));
    }

    _show(s) {
        const on = new Set(s.pages[s.page].map(i => s.items[i]));
        for (const c of s.items) {
            if (on.has(c)) { if (s.hidden.delete(c)) c.show(); } else if (c.visible) { c.hide(); s.hidden.add(c); }
        }
        const more = s.pages.length > 1;
        if (s.arrow.visible !== more) s.arrow.visible = more;
        // the dropdown's double chevron, or the pages' arrow pointing where the next page is
        const kind = this._dropdown ? 'moreDown' : (s.page < s.pages.length - 1) === (s.where === 'left') ? 'forward' : 'back';
        if (s.kind !== kind) {
            s.kind = kind;
            s.glyph.set_child(icon(kind, {size: 16, color: '#ffffff'})); // in the bar: white, whatever the glass
        }
        s.glyph.rotation_angle_z = 0;
    }

    /** The drawer: the items past the first page, moved under the bar in their order, the arrow turned over. */
    _open(s) {
        s.drawer.remove_all_transitions(); // a fade under way puts its items back first
        if (s.open || s.pages.length < 2) return;
        for (const o of this._sides) if (o !== s) this._close(o);
        s.open = true;
        const rest = s.pages.slice(1).flat().map(i => s.items[i]);
        // in the bar's own order, top to bottom
        const ordered = s.where === 'left' ? rest : [...rest].reverse();
        this._moving = true;
        for (const c of ordered) {
            s.box.remove_child(c);
            s.row.add_child(this._entry(c, s.where === 'left'));
            c.show();
            s.hidden.delete(c);
        }
        this._moving = false;
        s.moved = ordered;
        const d = s.drawer;
        setGlass(d, inkMode());
        d.visible = true;
        const [ax, ay] = s.arrow.get_transformed_position();
        const [, dw] = d.get_preferred_width(-1);
        const m = Main.layoutManager.primaryMonitor;
        // away from the island: under the left items, ending at the arrow; under the right ones, starting at it
        const x = s.where === 'left' ? ax + s.arrow.width - dw : ax;
        d.set_position(Math.round(Math.max(m.x + 4, Math.min(x, m.x + m.width - dw - 4))), Math.round(ay + s.arrow.height + DRAWER_GAP + 5));
        d.translation_y = -6;
        d.ease({opacity: 255, translation_y: 0, duration: TURN_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        s.glyph.ease({rotation_angle_z: 180, duration: TURN_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        s.arrow.add_style_pseudo_class('checked');
        this._catcher.set_position(0, 0);
        this._catcher.set_size(global.stage.width, global.stage.height);
        this._catcher.show();
        // a press anywhere but the drawer, its arrow or a menu opened from it puts the items back
        this._pressId = global.stage.connect('captured-event', (_a, ev) => {
            const t = ev.type();
            if (t !== Clutter.EventType.BUTTON_PRESS && t !== Clutter.EventType.TOUCH_BEGIN) return Clutter.EVENT_PROPAGATE;
            const src = global.stage.get_event_actor?.(ev) ?? ev.get_source?.();
            const g = global.stage.get_grab_actor();
            if (src && (d.contains(src) || s.arrow.contains(src))) return Clutter.EVENT_PROPAGATE;
            if (g && g !== global.stage && !d.contains(g)) return Clutter.EVENT_PROPAGATE; // a menu of one of its items is open
            this._close(s);
            return Clutter.EVENT_PROPAGATE;
        });
    }

    /**
     * One row of the drawer around a bar item: the item as it is, and, for an item that is only an icon, its name beside it (a click
     * on the name works the item as a click on it would). On the left an item with a menu gets an arrow at the row's end, and its
     * menu opens beside the drawer as a card for that item, like a submenu, instead of under the item.
     */
    _entry(c, side = false) {
        const entry = new St.BoxLayout({style_class: 'gl-bar-drawer-item', reactive: true, track_hover: true, x_expand: true});
        entry.add_child(c);
        // an item its extension destroys while in the drawer hides its row (destroying a parent mid-destroy aborts Clutter); the
        // row itself goes when the drawer closes
        c.connectObject('destroy', () => { this._dead.add(c); entry.hide(); }, entry);
        const btn = c.get_first_child?.() ?? c;
        if (side && btn.menu?.toggle && btn.menu._boxPointer) {
            this._aside(btn.menu, entry);
            const arrow = new St.Button({style_class: 'gl-bar-drawer-arrow', can_focus: true, accessible_name: btn.accessible_name || 'Open',
                child: icon('forward', {size: 14}), x_expand: true, x_align: Clutter.ActorAlign.END, y_align: Clutter.ActorAlign.CENTER});
            arrow.connect('clicked', () => btn.menu.toggle());
            entry.add_child(arrow);
            return entry;
        }
        const all = a => [a, ...a.get_children().flatMap(all)];
        const worded = all(c).some(a => (a instanceof St.Label || a instanceof Clutter.Text) && a.text?.trim());
        if (worded) return entry;
        const key = Object.entries(Main.panel.statusArea).find(([, v]) => v?.container === c)?.[0] ?? '';
        const name = btn.accessible_name || c.accessible_name || key.replace(/^guava-tool-/, '').replace(/[-_]+/g, ' ').replace(/^\w/, m => m.toUpperCase());
        if (!name) return entry;
        const label = new St.Button({style_class: 'gl-bar-drawer-name', label: name, x_expand: true, x_align: Clutter.ActorAlign.START,
            can_focus: true, accessible_name: name});
        label.connect('clicked', () => {
            if (btn.menu?.toggle) btn.menu.toggle();
            else if (typeof btn._run === 'function') btn._run();
            else btn.emit?.('clicked', 1);
        });
        entry.add_child(label);
        return entry;
    }

    /** The menu opens to the right of `row` (its arrow on its left side), until it is put back (`_back`). */
    _aside(menu, row) {
        if (!menu._glAside) menu._glAside = {source: menu.sourceActor, side: menu._arrowSide, user: menu._boxPointer._userArrowSide};
        menu.sourceActor = row;
        menu._arrowSide = St.Side.LEFT;
        menu._boxPointer._userArrowSide = St.Side.LEFT;
        menu._boxPointer._arrowSide = St.Side.LEFT;
    }

    /** A drawer item's menu opens under it in the bar again. */
    _back(c) {
        const menu = (c.get_first_child?.() ?? c).menu, a = menu?._glAside;
        if (!a) return;
        if (menu.isOpen) menu.close();
        menu.sourceActor = a.source;
        menu._arrowSide = a.side;
        menu._boxPointer._userArrowSide = a.user;
        menu._boxPointer._arrowSide = a.user;
        delete menu._glAside;
    }

    /** The items go back into the bar where they were, hidden, and the arrow turns back. */
    _close(s, animate = true) {
        if (!s.open) {
            if (!animate) s.drawer.remove_all_transitions(); // a fade under way puts its items back now
            return;
        }
        s.open = false;
        if (this._pressId) { global.stage.disconnect(this._pressId); this._pressId = 0; }
        if (!this._sides.some(o => o.open)) this._catcher.hide();
        s.arrow.remove_style_pseudo_class('checked');
        const d = s.drawer;
        d.remove_all_transitions();
        s.glyph.remove_all_transitions();
        if (animate) {
            // the drawer fades out whole; its items go back once it is gone, or it would shrink to its padding as it fades
            d.ease({opacity: 0, duration: TURN_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC, onStopped: () => this._putBack(s)});
            s.glyph.ease({rotation_angle_z: 0, duration: TURN_MS, mode: Clutter.AnimationMode.EASE_OUT_CUBIC});
        } else {
            s.glyph.rotation_angle_z = 0;
            this._putBack(s);
        }
    }

    /** The items go back into the bar where they were, hidden, and the drawer is put away. */
    _putBack(s) {
        this._moving = true;
        // back in their order: before the arrow on the left (the side's inner end), right after it on the right
        let after = s.arrow;
        for (const c of s.moved) {
            if (this._dead.has(c)) continue;
            const entry = c.get_parent();
            if (!entry || entry.get_parent() !== s.row) continue; // gone with its extension meanwhile
            this._back(c);
            entry.remove_child(c);
            entry.destroy();
            if (s.where === 'left') {
                s.box.insert_child_below(c, s.arrow);
            } else {
                s.box.insert_child_above(c, after);
                after = c;
            }
            c.hide();
            s.hidden.add(c);
        }
        s.row.destroy_all_children();
        this._moving = false;
        s.moved = [];
        s.drawer.opacity = 0;
        s.drawer.visible = false;
    }
}
