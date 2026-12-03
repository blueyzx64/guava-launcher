import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {PILL} from '../model/pillTokens.js';

/**
 * GNOME's calendar and notifications (the clock menu's content) lent to the island's calendar card while it is open, and given back to
 * GNOME's menu when the card closes (or Guava stops). The clock button itself stays hidden in the bar (ui/topBar.js).
 */
export class CalendarLend {
    constructor({disposer}) {
        this._dm = Main.panel.statusArea.dateMenu ?? null;
        this._home = null;
        disposer.add(() => this.giveBack());
    }

    /** GNOME's #calendarArea row (the notification list, then the calendar column). */
    _area() {
        const find = a => (a.get_name?.() === 'calendarArea' ? a : a.get_children().map(find).find(Boolean) ?? null);
        return this._dm ? find(this._dm.menu.box) ?? this._home?.area ?? null : null;
    }

    /** The card's size around it: its natural size (the smaller .guava-datemenu rules), 14 px of padding and the 40 px header. */
    size() {
        const a = this._area();
        if (!a) return {w: 440, h: 200};
        const [, w] = a.get_preferred_width(-1), [, h] = a.get_preferred_height(w);
        // Compact, and never taller than the island's shape can draw with its shadow (PILL.surface.shapeH less the shadow's reach);
        // the notification list scrolls inside it
        return {w: Math.ceil(Math.min(640, w + 28)), h: Math.ceil(Math.min(PILL.surface.shapeH - 48, h + 28 + 40))};
    }

    /** Takes the row out of GNOME's menu (set to today, as GNOME does when its menu opens); null when there is none. */
    take() {
        const a = this._area();
        if (!a) return null;
        if (!this._home) this._home = {area: a, parent: a.get_parent()};
        a.get_parent()?.remove_child(a);
        this.today();
        return a;
    }

    /** Today, as GNOME sets it when its menu opens; only when the day changed (setting it rebuilds the calendar's grid). */
    today() {
        try {
            const now = new Date();
            // Unchanged (still today, the calendar still on it): nothing to do
            const day = now.toDateString(), shown = this._dm._calendar?._selectedDate?.toDateString?.();
            if (day === this._day && (shown === undefined || shown === day)) return;
            this._day = day;
            this._dm._calendar?.setDate(now);
            this._dm._date?.setDate(now);
            this._dm._eventsItem?.setDate(now);
        } catch (e) { console.warn(`guava-launcher: calendar: ${e.message}`); }
    }

    /** Back into GNOME's menu (`from`: only if the row is still in that card; a newer card may hold it now). */
    giveBack(from = null) {
        const h = this._home;
        if (!h || (from && h.area.get_parent() !== from)) return;
        this._home = null;
        h.area.get_parent()?.remove_child(h.area);
        h.parent.add_child(h.area);
    }
}
