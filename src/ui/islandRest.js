import Clutter from 'gi://Clutter';
import GnomeDesktop from 'gi://GnomeDesktop';
import St from 'gi://St';

import {PILL} from '../model/pillTokens.js';

const R = PILL.rest;
const PARK = -2000;

/**
 * The resting island's row: GNOME's search field look at its left, a glyph and "Search" (a click there opens the search), and
 * the time at its right end (no date; a click opens the calendar card out of the island). It shows while the shape is the idle island
 * (on the desktop and in the overview alike) and rides its hover and press scale.
 */
export class IslandRest {
    /** @param {import('./pillSurface.js').PillSurface} surface @param {{onTime: () => void}} o */
    constructor(surface, {onTime}) {
        this._s = surface;
        this._clock = new GnomeDesktop.WallClock({time_only: true});
        this._time = new St.Label({style_class: 'gl-rest-time', y_align: Clutter.ActorAlign.CENTER});
        this.timeButton = new St.Button({style_class: 'gl-rest-time-btn gl-bar', reactive: true, can_focus: false, track_hover: true,
            accessible_name: 'Calendar and notifications', child: this._time, opacity: 0, translation_y: PARK, height: R.timeH});
        this.timeButton.set_pivot_point(0.5, 0.5);
        this._timeId = this.timeButton.connect('clicked', () => onTime());
        const syncTime = () => { this._time.text = this._clock.clock.trim(); };
        syncTime();
        this._clockId = this._clock.connect('notify::clock', syncTime);

        this._field = new St.BoxLayout({style_class: 'gl-field-row gl-bar', reactive: false, opacity: 0, translation_y: PARK});
        this._field.set_pivot_point(0.5, 0.5);
        this._field.add_child(new St.Icon({icon_name: 'system-search-symbolic', icon_size: R.glyph, style_class: 'gl-field-icon', y_align: Clutter.ActorAlign.CENTER}));
        this._field.add_child(new St.Label({text: 'Search', style_class: 'gl-field-text', y_align: Clutter.ActorAlign.CENTER}));

        surface.content.add_child(this.timeButton);
        surface.content.add_child(this._field);
        this._gone = false;
        this.timeButton.connect('destroy', () => { this._gone = true; });
        const idle = PILL.size.idle, last = {};
        this._layer = {apply: (v, k) => {
            // While media plays the resting island is the compact player (its art and bars): the field and the time stay away, never both
            const near = this._s.rest === PILL.size.compact ? 0 : Math.max(0, 1 - Math.abs(v.w - idle.w) / 16) * Math.max(0, 1 - Math.abs(v.h - idle.h) / 6);
            const op = Math.round(255 * near * near * Math.min(1, Math.max(0, v.vis)));
            const c = this._s.cx + v.dx + v.nx, cy = v.top + v.h / 2, sc = Math.round(k * 1000) / 1000;
            const tw = this.timeButton.width, fh = this._field.height;
            // scaled about their own centres: the offsets from the island's centre scale with it
            const tx = Math.round((c + (v.w / 2 - R.inset - tw / 2) * k - tw / 2) * 10) / 10;
            const fw = this._field.width;
            const fx = Math.round((c - (v.w / 2 - R.fieldInset - fw / 2) * k - fw / 2) * 10) / 10;
            const ty = op ? Math.round((cy - R.timeH / 2) * 10) / 10 : PARK, fy = op ? Math.round((cy - fh / 2) * 10) / 10 : PARK;
            if (last.op !== op) {
                last.op = op;
                this.timeButton.opacity = op;
                this._field.opacity = op;
                this.timeButton.reactive = op > 128;
            }
            if (last.tx !== tx) { last.tx = tx; this.timeButton.translation_x = tx; }
            if (last.ty !== ty) { last.ty = ty; this.timeButton.translation_y = ty; }
            if (last.fx !== fx) { last.fx = fx; this._field.translation_x = fx; }
            if (last.fy !== fy) { last.fy = fy; this._field.translation_y = fy; }
            if (last.sc !== sc) { last.sc = sc; this.timeButton.set_scale(sc, sc); this._field.set_scale(sc, sc); }
        }};
        surface.addLayer(this._layer);
        surface.refresh();
    }

    destroy() {
        this._s.removeLayer(this._layer);
        this._clock.disconnect(this._clockId);
        this._clock.run_dispose();
        if (this._gone) return; // at logout it went with the stage
        this.timeButton.destroy();
        this._field.destroy();
    }
}
