import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {panelSize} from '../model/panelSize.js';
import {PanelUsage} from '../model/panelUsage.js';
import {caseOptions, suggest} from '../model/pasteAs.js';
import {PILL} from '../model/pillTokens.js';
import {CARD_FOR, cardPage} from './activityPages.js';
import {buildAppsPage, buildSearchPage} from './pages.js';
import {buildImagePick, loadPick} from './imagePick.js';
import {buildClipCard} from './clipCard.js';
import {buildEmojiCard} from './emojiCard.js';
import {buildPastePage} from './pasteCard.js';
import {pictureOf} from './picture.js';
import {Tooltip, onSuperTap} from './widgets.js';

const CARDS = [...Object.values(CARD_FOR), 'paste', 'clipboard', 'emoji'];
// Cards prepared ahead; activity cards only while their activity runs
const clamp01 = x => Math.min(1, Math.max(0, x));
const outQuint = x => 1 - (1 - x) ** 5;
const outBack = x => 1 + 2.70158 * (x - 1) ** 3 + 1.70158 * (x - 1) ** 2;

const PREDICT = ['quickSettings', 'paste', 'inbox', ...Object.values(CARD_FOR)];
const ALWAYS = new Set(['quickSettings', 'paste', 'inbox']);
const SAMPLE = '{"guava": [1, 2], "ripe": true}'; // Paste as sample: JSON shows the most rows
const PREPARE_N = 4;
const STAGGER_MAX = 30; // pages.js caps a tile's stagger index here
const P = PILL.panel;

/**
 * A panel's content holder, sized to the panel and centred on the pill. `body.hooks` (all optional): entry, reset(query),
 * refresh(), keys(event), update(data) (false asks for a rebuild), art, cells.
 */
const PanelHolder = GObject.registerClass({GTypeName: 'GuavaPanelHolder'}, class GuavaPanelHolder extends St.Widget {
    _init(body, cx) {
        super._init({name: 'guava-pill-panel', style_class: 'gl-panel', layout_manager: new Clutter.FixedLayout(), reactive: true});
        this.body = body;
        this.hooks = body.hooks ?? {};
        this.cacheKey = null;
        this.appsVersion = 0;
        this.retired = null;
        this.enters = null; // All apps' entering actors, found once (walking the grid is slow)
        this._cx = cx;
        this.add_child(body);
    }

    // Invisible pages (warming or parked) must not take the resting island's clicks
    vfunc_pick(ctx) {
        if (this.opacity < 2) return;
        super.vfunc_pick(ctx);
        // An overridden pick only picks this actor's box: pick the children too
        for (let c = this.get_first_child(); c; c = c.get_next_sibling()) c.pick(ctx);
    }

    place(w, h) {
        this.set_size(w, h);
        this.set_position(Math.round(this._cx - w / 2), PILL.top);
    }
});

/**
 * The pill's open states: the pill's shape grows into the panel and the content fades in on it. While a panel is open the event
 * machine holds its events and the bubbles tuck in; a modal grab on the frame gives Escape and click-away.
 */
export class PillPanels {
    /** @param {import('./pillSurface.js').PillSurface} surface @param {{events: import('./pillEvents.js').PillEvents, services: object, settings?: object}} o */
    constructor(surface, {events, services, settings = null}) {
        this._s = surface;
        this._events = events;
        this._services = services;
        this.state = 'idle';
        this._opts = {};
        this._page = null;
        this._cache = new Map();
        this._grab = null;
        this._grabId = 0;
        this._warmId = 0;
        this._rewarmId = 0;
        this._prepId = 0;
        this._settings = settings;
        this._usage = new PanelUsage(settings?.get_string('panel-usage'));
        this._prepared = new Set();
        this._toastIds = new Set();
        this._inOverview = false;
        this._backTo = null;
        this.tooltip = new Tooltip(surface.frame);
        this._scrimId = surface.scrim.connect('clicked', () => this._clickAway());
        // Clip every page on the content layer to the shape as it is each frame
        this._clipLayer = {apply: v => {
            const left = surface.cx + (v.dx ?? 0) + (v.nx ?? 0) - v.w / 2;
            for (const p of surface.content.get_children()) {
                if (!(p instanceof PanelHolder) || p.opacity === 0) continue;
                p.set_clip(left - p.x - p.translation_x, v.top - p.y - p.translation_y, v.w, v.h);
            }
        }};
        surface.addLayer(this._clipLayer);
        // GNOME destroys the stage's actors before extensions are disabled at logout: a gone scrim is left alone
        surface.scrim.connect('destroy', () => { this._scrimId = 0; });
        this._warm();
        this._appSys = Shell.AppSystem.get_default();
        this._installedId = this._appSys.connect('installed-changed', () => {
            const ap = this._cache.get('apps');
            if (ap) ap.enters = null;
            if (this._rewarmId) GLib.Source.remove(this._rewarmId);
            this._rewarmId = GLib.timeout_add(GLib.PRIORITY_LOW, 1000, () => {
                this._rewarmId = 0;
                if (this.expanded || this._warmId) return GLib.SOURCE_CONTINUE;
                this._warm();
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    get expanded() { return this.state !== 'idle'; }

    get inOverview() { return this._inOverview; }

    get page() { return this._page; }

    /** Where `actor` (inside the open page) will be on the stage once the page has grown in: its final layout, not mid-spring. */
    finalPosition(actor) {
        const page = this._page;
        let x = 0, y = 0;
        for (let a = actor; a && a !== page; a = a.get_parent()) { x += a.x; y += a.y; }
        const [cx, cy] = this._s.content.get_transformed_position();
        return [cx + page.x + x, cy + page.y + y];
    }

    desktopCells() { return this.state === 'desktopCard' ? this._page?.hooks.cells ?? [] : []; }

    get backLabel() { return this._fromSearch ? 'Back to search' : 'Close'; }

    setOverview(on) {
        if (on === this._inOverview) return;
        this._inOverview = on;
        if (on) this._events.bubbles?.closeCard();
        this._close(true);
        this._events.setOverview(on);
    }

    _warm() {
        // The calendar too: its first opening restyles GNOME's calendar
        const todo = ['search', 'apps', 'clipboard', 'emoji', ...(this._services.calendar ? ['calendarCard'] : [])];
        this._warmId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            const state = todo.shift();
            const opts = state === 'clipboard' ? {entries: this._services.clip.history.length} : state === 'calendarCard' ? this._cardOpts(state) : {};
            const page = this._page?.cacheKey === state ? this._page : this._cached(state, panelSize(state, opts), null);
            // Painted once at 1/255 (invisible but not skipped) in its open place, so styling, icons and the first paint happen now.
            // Parked pages sit above the screen, where Clutter culls them. `reactive` is left alone: toggling it costs a slow frame.
            if (page !== this._page) {
                page.translation_y = 0;
                page.opacity = 1;
            }
            page.visible = true;
            if (todo.length) return GLib.SOURCE_CONTINUE;
            this._warmId = GLib.timeout_add(GLib.PRIORITY_LOW, 400, () => {
                this._warmId = 0;
                for (const p of this._cache.values()) if (p !== this._page) this._park(p);
                this._prepareCards();
                return GLib.SOURCE_REMOVE;
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    /** Builds and paints the cards most likely to open next once, invisibly, while idle, then drops them, so first openings don't hitch. */
    _prepareCards() {
        const live = Object.entries(CARD_FOR).filter(([k]) => this._services.activities.has(k)).map(([, c]) => c);
        // What runs right now goes first
        const fresh = live.filter(c => !this._prepared.has(c));
        if (this._prepId) { for (const c of fresh.reverse()) if (!this._prepTodo.includes(c)) this._prepTodo.unshift(c); return; }
        const todo = this._prepTodo = [...fresh, ...this._usage.predict(PREDICT.filter(c => ALWAYS.has(c) || live.includes(c)), live, PREPARE_N, Date.now())
            .filter(c => !this._prepared.has(c) && !fresh.includes(c))];
        if (!todo.length) return;
        let shown = null;
        // 600 ms apart: never during a closing pill's spring (360 ms)
        this._prepId = GLib.timeout_add(GLib.PRIORITY_LOW, 600, () => {
            shown?.destroy();
            shown = null;
            if (this.expanded || !todo.length) { this._prepId = 0; return GLib.SOURCE_REMOVE; }
            // Only while nothing moves: a first paint may hitch
            if (this._s.animating || this._events.busy || Main.overview.visible || Main.overview.animationInProgress) return GLib.SOURCE_CONTINUE;
            const state = todo.shift();
            const kind = Object.keys(CARD_FOR).find(k => CARD_FOR[k] === state);
            if (kind && !this._services.activities.has(kind)) return GLib.SOURCE_CONTINUE;
            try {
                const sz = panelSize(state, state === 'paste' ? {options: suggest(SAMPLE).length, caseRow: caseOptions(SAMPLE).length > 0} : this._cardOpts(state));
                const args = {island: this, sz, services: this._services, tooltip: this.tooltip};
                shown = this._mount(this._holder(state === 'paste' ? buildPastePage({...args, text: SAMPLE}) : state === 'clipboard' ? buildClipCard(args) : cardPage(state, args), sz));
                shown.reactive = false;
                shown.opacity = 1;
                this._prepared.add(state);
                // Dropped once a frame has painted it (the second frame after mounting: the first may have started before)
                const done = shown;
                let frames = 0;
                const paintId = global.stage.connect('after-paint', () => {
                    if (++frames < 2) return;
                    global.stage.disconnect(paintId);
                    this._dropPaint = 0;
                    this._dropId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                        this._dropId = 0;
                        if (shown === done) { shown.destroy(); shown = null; }
                        return GLib.SOURCE_REMOVE;
                    });
                });
                this._dropPaint = paintId;
                done.queue_redraw();
            } catch (e) {
                console.warn(`guava-launcher: preparing ${state}: ${e.message}`);
            }
            return GLib.SOURCE_CONTINUE;
        });
    }

    _cached(state, sz, reuse) {
        const svc = this._services;
        let page = this._cache.get(state);
        if (page && state !== 'clipboard' && state !== 'calendarCard' && state !== 'emoji' && page.appsVersion !== svc.apps.version) { this._cache.delete(state); page.destroy(); page = null; }
        if (!page) {
            const args = {island: this, sz, services: svc, tooltip: this.tooltip};
            const body = state === 'search' ? buildSearchPage({...args, query: ''}) : state === 'clipboard' ? buildClipCard(args)
                : state === 'emoji' ? buildEmojiCard(args)
                : state === 'calendarCard' ? cardPage(state, args) : buildAppsPage(args);
            page = this._holder(body, sz);
            page.appsVersion = svc.apps.version;
            page.cacheKey = state;
            this._s.content.add_child(page);
            this._park(page);
            this._cache.set(state, page);
        } else {
            page.retired = null;
            page.remove_all_transitions();
            page.place(sz.w, sz.h);
        }
        reuse?.(page);
        return page;
    }

    _holder(body, sz) {
        const h = new PanelHolder(body, this._s.cx);
        h.place(sz.w, sz.h);
        h.connect('key-press-event', (_a, ev) => {
            if (h.hooks.keys?.(ev)) return Clutter.EVENT_STOP;
            if (ev.get_key_symbol() !== Clutter.KEY_Escape) return Clutter.EVENT_PROPAGATE;
            const text = this.state === 'search' ? this._page?.hooks.entry?.get_text() : '';
            if (text) this._page.hooks.entry.set_text('');
            else if (this.state !== 'search' && this._fromSearch) this.back();
            else this.collapse();
            return Clutter.EVENT_STOP;
        });
        onSuperTap(h, () => this._services.superTap?.(), () => this._services.overviewTap?.());
        // ClutterText keeps a modifier's events to itself: the field listens too
        if (h.hooks.entry) onSuperTap(h.hooks.entry.clutter_text, () => this._services.superTap?.(), () => this._services.overviewTap?.());
        return h;
    }

    _pageFor(state, opts, sz) {
        const args = {island: this, sz, services: this._services, tooltip: this.tooltip};
        switch (state) {
        case 'search': return this._cached('search', sz, p => p.hooks.reset(opts.query ?? ''));
        case 'apps': return this._cached('apps', sz, null);
        case 'paste': return this._mount(this._holder(buildPastePage({...args, text: opts.text}), sz));
        case 'clipboard': return this._cached('clipboard', sz, p => p.hooks.refresh?.());
        case 'emoji': return this._cached('emoji', sz, p => p.hooks.refresh());
        // Kept: GNOME's calendar moves into it once (moving it restyles the whole calendar)
        case 'calendarCard': return this._cached('calendarCard', sz, p => { p.body?.set_size(sz.w, sz.h); p.hooks.refresh?.(); });
        case 'imagePick': return this._mount(this._holder(buildImagePick({...args, pick: opts.pick,
            onPick: hex => { this.collapse(); this._services.tools?.color.copied(hex); }}), sz));
        default: return this._mount(this._holder(cardPage(state, args), sz));
        }
    }

    _mount(h) { this._s.content.add_child(h); return h; }

    /** Out of sight but still mapped (above the screen, out of every pick), so the next opening skips relayout and first paint. */
    _park(page) {
        page.opacity = 0;
        page.translation_y = -2000;
    }

    _go(state, opts = {}) {
        // Over the overview only the search and All apps open
        if (this._inOverview && state !== 'search' && state !== 'apps') { this._flyFrom = null; return; } // a fly-in asked for meanwhile must not reach a later page
        const from = this.state;
        if (from === 'search' && state !== 'search') this._lastQuery = this._page?.hooks.entry?.get_text() ?? '';
        if (from === 'idle') this._lastQuery = '';
        if (state !== 'search') this._fromSearch = from === 'search' || (this._fromSearch && from !== 'idle');
        const sz = panelSize(state, opts);
        this.state = state;
        this._opts = opts;
        if (from === 'idle') {
            this._events.bubbles?.cardOpen && this._events.bubbles.closeCard();
            this._events.setPanel(true);
            this._s.setHitEnabled(false);
        }
        const tok = from === 'idle' ? 'open' : 'morph';
        this._tok = tok;
        this._tokAt = GLib.get_monotonic_time();
        this._s.setShape({w: sz.w, h: sz.h, r: P.radius, top: PILL.top}, tok);
        this._setPage(this._pageFor(state, opts, sz), PILL.spring[tok].duration);
        this._syncScrim();
        this._focus();
    }

    _setPage(page, shapeS) {
        const old = this._page;
        this._page = page;
        page.visible = true;
        if (!page.reactive) page.reactive = true;
        this._s.content.set_child_above_sibling(page, null);
        if (old && old !== page) this._retire(old);
        const slow = St.Settings.get().slow_down_factor;
        page.remove_all_transitions();
        page.opacity = 0;
        page.set_pivot_point(0.5, 0);
        page.set_scale(P.inScale, P.inScale);
        page.translation_y = P.inY;
        const fly = this._flyFrom;
        this._flyFrom = null;
        const delay = fly ? 0 : Math.round(shapeS * P.inAt * 1000 * slow);
        if (fly && page.hooks.art) this._flyArt(fly, page, shapeS * slow);
        page.ease({opacity: 255, scale_x: 1, scale_y: 1, translation_y: 0, delay,
            duration: Math.round(P.inMs * slow), mode: Clutter.AnimationMode.EASE_OUT_QUART});
        // The rows' entrance is set up after the morph's first frame has gone out
        if (delay > 40) {
            const t0 = GLib.get_monotonic_time();
            this._afterPaint(() => { if (this._page === page) this._stagger(page, Math.max(0, delay - Math.round((GLib.get_monotonic_time() - t0) / 1000)), slow); });
        } else {
            this._stagger(page, delay, slow);
        }
    }

    /** A copy of the pill's cover art travels to the card's art while the card grows; it rides the card's shape, never outside it. */
    _flyArt(from, page, seconds) {
        const to = page.hooks.art, surface = this._s;
        const content = surface.content;
        const ART = 56, k0 = from.width / ART;
        // The placeholder's style goes under the picture (St paints a child's background over its own content)
        const pic = pictureOf(to) ?? pictureOf(from);
        const ghost = new St.Bin({width: ART, height: ART, style: pic ? 'border-radius: 14px;' : (to.get_style() ?? from.get_style()), reactive: false,
            child: new Clutter.Actor({content: pic, content_gravity: Clutter.ContentGravity.RESIZE_FILL})});
        ghost.set_pivot_point(0, 0);
        content.add_child(ghost);
        const [fx, fy] = from.get_transformed_position(), [cx0, cy0] = content.get_transformed_position();
        const start = {x: fx - cx0, y: fy - cy0};
        ghost.set_position(Math.round(start.x), Math.round(start.y));
        ghost.set_scale(k0, k0);
        to.opacity = 0;
        let w0 = null;
        let offset = null;
        let gone = false;
        const finish = () => {
            if (gone) return;
            gone = true;
            surface.removeLayer(layer);
            if (to.get_parent()) to.opacity = 255;
            ghost.destroy();
        };
        const layer = {apply: v => {
            if (gone) return;
            const t = surface.target;
            w0 ??= v.w;
            if (t.w < w0) { finish(); return; } // closed before it was out: never jump back to its start
            // The target is known once the card has laid it out; until then it waits at its start
            if (!offset && !(to.has_allocation() && page.has_allocation())) return;
            if (!offset) {
                let x = page.x, y = page.y;
                for (let a = to; a && a !== page; a = a.get_parent()) { x += a.x; y += a.y; }
                offset = {x: x - (surface.cx - t.w / 2), y: y - t.top};
            }
            const p = Math.min(1, Math.max(0, (v.w - w0) / Math.max(1, t.w - w0)));
            const left = surface.cx + (v.dx ?? 0) + (v.nx ?? 0) - v.w / 2, top = v.top;
            const sc = k0 + (1 - k0) * p, size = ART * sc;
            let x = start.x + (left + offset.x - start.x) * p, y = start.y + (top + offset.y - start.y) * p;
            x = Math.min(Math.max(x, left + 4), left + v.w - size - 4);
            y = Math.min(Math.max(y, top + 4), top + v.h - size - 4);
            ghost.set_position(x, y);
            ghost.set_scale(sc, sc);
        }};
        surface.addLayer(layer);
        let id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.round(seconds * 1000) + 60, () => { id = 0; finish(); return GLib.SOURCE_REMOVE; });
        to.connect('destroy', () => { if (id) GLib.Source.remove(id); id = 0; finish(); });
    }

    _stagger(page, base, slow) {
        const ms = x => x * slow;
        // All apps' grid is found once (and again when a tile has gone); the other pages are walked each time
        let list = page.cacheKey === 'apps' ? page.enters : null;
        if (!list) {
            list = [];
            const find = a => { if (a._in) { list.push(a); return; } for (const c of a.get_children()) find(c); };
            find(page);
            if (page.cacheKey === 'apps') page.enters = list;
        }
        // One timeline moves every row: two transitions per row cost the opening's first frame up to 8 ms to set up
        page.entering?.stop();
        page.entering = null;
        const rows = [];
        for (const a of list) {
            const e = a._in;
            if (!a.get_parent()) { page.enters = null; continue; }
            if (e.kind === 'row' && e.i >= STAGGER_MAX) { a.opacity = 255; a.translation_y = 0; continue; } // tiles below the fold stay still
            if (e.kind === 'row') rows.push({a, icon: false, at: base + ms(e.i * 18), fade: ms(220), move: ms(360)});
            else if (e.kind === 'icon') { a.set_pivot_point(0.5, 0.5); rows.push({a, icon: true, at: base + ms(e.i * 16), fade: ms(200), move: ms(420)}); }
        }
        const step = t => {
            for (const r of rows) {
                const f = clamp01((t - r.at) / r.fade), m = clamp01((t - r.at) / r.move);
                r.a.opacity = Math.round(255 * outQuint(f));
                if (r.icon) {
                    const k = outBack(m);
                    r.a.translation_y = -6 * (1 - k);
                    r.a.set_scale(0.8 + 0.2 * k, 0.8 + 0.2 * k);
                } else {
                    r.a.translation_y = -4 * (1 - outQuint(m));
                }
            }
        };
        const end = Math.max(0, ...rows.map(r => r.at + r.move));
        if (!rows.length || !St.Settings.get().enable_animations || end <= 0) { step(Infinity); return; }
        step(0);
        const tl = page.entering = new Clutter.Timeline({actor: page, duration: Math.ceil(end)});
        tl.connect('new-frame', () => step(tl.get_elapsed_time()));
        tl.connect('stopped', () => { step(Infinity); if (page.entering === tl) page.entering = null; });
        tl.start();
    }

    _retire(old) {
        const mark = old.retired = {};
        old.remove_all_transitions();
        old.ease({opacity: 0, scale_x: P.outScale, scale_y: P.outScale, duration: Math.round(P.outMs * St.Settings.get().slow_down_factor),
            mode: Clutter.AnimationMode.EASE_OUT_QUAD, onComplete: () => {
                if (!old.cacheKey) old.destroy();
                else if (old.retired === mark) {
                    this._park(old);
                    if (old.cacheKey === 'search') old.hooks.refresh?.();
                }
            }});
    }

    _close(animate = true) {
        if (!this.expanded) return;
        this._release(true);
        this._backTo = null;
        this.state = 'idle';
        const old = this._page;
        this._page = null;
        if (old) this._retire(old);
        this._syncScrim();
        // Only the island's own focus goes (a tool started from it may hold the keys by now), after the closing's first frame
        this._afterPaint(() => {
            const f = global.stage.get_key_focus();
            if (!this.expanded && f && this._s.frame.contains(f)) global.stage.set_key_focus(null);
        });
        if (!this._warmId) this._prepareCards();
        if (!animate) return;
        // The content leaves in 100 ms while the shape closes at once (a hold froze a panel that was still opening)
        this._s.setShape({...this._s.rest, top: PILL.top}, 'close');
        this._s.setHitEnabled(true);
        this._events.setPanel(false);
    }

    /** A click outside closes the panel; a click on a window raises and focuses it once the grab is gone. */
    _clickAway() {
        const [x, y] = global.get_pointer();
        const ws = global.workspace_manager.get_active_workspace();
        const hit = global.display.sort_windows_by_stacking(ws.list_windows().filter(w => !w.minimized && w.showing_on_its_workspace() &&
            w.get_window_type() !== Meta.WindowType.DESKTOP)).reverse().find(w => {
            const r = w.get_frame_rect();
            return x >= r.x && x < r.x + r.width && y >= r.y && y < r.y + r.height;
        });
        this.collapse();
        if (!this._inOverview) hit?.activate(global.get_current_time());
    }

    _syncScrim() {
        const on = this.expanded;
        if (this._s.scrim.reactive !== on) this._s.scrim.reactive = on;
    }

    /** The keyboard goes to the panel (its entry when it has one); the modal grab waits for the first frame of the morph. */
    _focus() {
        const p = this._page;
        // A page with a field takes the keys at once (typing right after Super must not be lost); others wait for the morph to settle,
        // as moving the focus mid-morph blocks a frame
        if (p?.hooks.entry) p.hooks.entry.grab_key_focus();
        else if (this._grab) this._focusLater(p);
        // Unredirect off so a fullscreen app drawn straight to the screen doesn't hide the panel
        if (!this._noUnredirect) { global.compositor.disable_unredirect(); this._noUnredirect = true; }
        if (this._grab || this._grabId) return;
        // The session's first modal grab blocks the main loop for ~60 ms, so it waits until the opening shape has settled.
        // Until then the panel already has the keyboard and the scrim takes click-away.
        const grab = () => {
            this._grabId = 0;
            if (!this.expanded || this._grab) return GLib.SOURCE_REMOVE;
            this._grab = Main.pushModal(this._s.frame, {actionMode: Shell.ActionMode.POPUP}) || null;
            const q = this._page;
            if (q?.hooks.entry) q.hooks.entry.grab_key_focus(); else q?.grab_key_focus(); // pushModal moves the key focus away
            this._grabbedOnce = true;
            return GLib.SOURCE_REMOVE;
        };
        const wait = Math.round(PILL.spring.open.duration * 1000 * St.Settings.get().slow_down_factor);
        this._grabId = this._grabbedOnce && p?.hooks.entry ? GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, grab) : GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, wait, grab);
    }

    /** The keys move to `actor` once the shape has settled: moving them mid-morph costs a slow frame. */
    _focusLater(actor) {
        if (!actor) return;
        if (this._focusId) GLib.Source.remove(this._focusId);
        const ms = Math.round(PILL.spring[this._tok ?? 'morph'].duration * 1000 * St.Settings.get().slow_down_factor);
        this._focusId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, ms, () => {
            this._focusId = 0;
            if (this.expanded && actor.mapped && this._page?.contains(actor)) actor.grab_key_focus();
            return GLib.SOURCE_REMOVE;
        });
    }

    _afterPaint(fn) {
        (this._paintFns ??= []).push(fn);
        if (this._paintId) return;
        this._paintId = global.stage.connect('after-paint', () => {
            global.stage.disconnect(this._paintId);
            this._paintId = 0;
            const fns = this._paintFns.splice(0);
            this._paintIdle = GLib.idle_add(GLib.PRIORITY_HIGH_IDLE, () => {
                this._paintIdle = 0;
                for (const f of fns) { try { f(); } catch (e) { console.error(`guava-launcher: ${e}`); } }
                return GLib.SOURCE_REMOVE;
            });
        });
    }

    /** Gives the keys back; `later`, after the closing's first frame (handing the focus back costs that frame up to 6 ms). */
    _release(later = false) {
        if (this._grabId) { GLib.Source.remove(this._grabId); this._grabId = 0; }
        if (this._grab) (this._oldGrabs ??= []).push(this._grab);
        this._grab = null;
        const pop = () => { for (const g of this._oldGrabs?.splice(0) ?? []) Main.popModal(g); };
        if (later) this._afterPaint(pop); else pop();
        if (this._noUnredirect) { global.compositor.enable_unredirect(); this._noUnredirect = false; }
    }

    openSearch(query = '') {
        if (this.state === 'search') { if (query) this._page?.hooks.reset?.(query); this._focus(); return; }
        this._backTo = null;
        this._go('search', {query});
    }

    openApps() { this._go('apps'); }

    query() { return this.state === 'search' ? this._page?.hooks.entry?.get_text() ?? '' : ''; }

    /** @param {string} state @param {{fromPill?: St.Widget|null}} [o] fromPill: the compact pill's cover art, which flies into the card */
    openCard(state, {fromPill = null} = {}) {
        this._flyFrom = this.state === 'idle' ? fromPill : null;
        this._noteOrigin();
        this._noteUse(state);
        if (state === 'inbox') this._events.openInbox();
        // With no timer running, opening the card starts one at 5:00
        if (state === 'timerCard' && !this._services.activities.has('timer')) this._services.timer.start(300);
        this._go(state, this._cardOpts(state));
    }

    openPaste(text) {
        const show = t => {
            // Nothing to paste: the Clipboard card, with its empty state when nothing was ever copied
            if (!t?.trim()) { this.openClipboard(); return; }
            if (this.state !== 'clipboard') this._noteOrigin();
            this._noteUse('paste');
            this._go('paste', {text: t, options: suggest(t).length, caseRow: caseOptions(t).length > 0});
            this._focusLater(this._page?.body);
        };
        if (text != null) show(text); else this._services.clip.read(show);
    }

    /** A picture's colour picker: the picture in a card, a click copies a colour. */
    openImagePick(path) {
        const token = this._pickToken = (this._pickToken ?? 0) + 1;
        loadPick(path).then(pick => {
            if (token !== this._pickToken || this._inOverview) return;
            this._noteOrigin();
            this._go('imagePick', {w: pick.size.w, h: pick.size.h, pick});
        }).catch(e => {
            console.warn(`guava-launcher: picture for the colour picker: ${e.message}`);
            this.toast('Could not open the picture');
        });
    }

    openClipboard() {
        if (this.state === 'idle') this._noteOrigin();
        this._noteUse('clipboard');
        this._go('clipboard', {entries: this._services.clip.history.length});
    }

    openEmoji() {
        this._noteOrigin();
        this._go('emoji');
    }

    reshape({w, h}, body = null) {
        if (!this.expanded || (body && this._page?.body !== body)) return;
        this._page.place(w, h);
        this._opts = {...this._opts, w, h};
        this._s.setShape({w, h, r: P.radius, top: PILL.top}, 'morph');
    }

    collapse() { this._close(true); }

    back() {
        if (this._fromSearch || this.state === 'apps') this.openSearch(this._lastQuery ?? '');
        else this.collapse();
    }

    resize({w, h}) {
        if (this.state !== 'search') return;
        this._page?.place(w, h);
        // While still opening, a new height joins the opening spring
        const opening = this._tok && GLib.get_monotonic_time() - this._tokAt < PILL.spring[this._tok].duration * 1e6 * St.Settings.get().slow_down_factor;
        this._s.setShape({w, h, r: P.radius, top: PILL.top}, opening ? this._tok : 'morph');
    }

    toast(text) { this._services.toast?.(text); }

    /** A switch from the extension's settings (on when there are none, as in tests). */
    flag(key) { return this._settings?.get_boolean(key) ?? true; }

    opening(app) { this._services.opening?.(app); this.launched(); }

    launched() { if (this._inOverview && Main.overview.visible) Main.overview.hide(); }

    queueToast(text) {
        const id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 450, () => { this._toastIds.delete(id); this.toast(text); return GLib.SOURCE_REMOVE; });
        this._toastIds.add(id);
    }

    refreshActivity() {
        const kind = Object.keys(CARD_FOR).find(k => CARD_FOR[k] === this.state);
        // A new activity: its card is prepared while idle
        if (!kind) { if (!this.expanded && !this._warmId) this._prepareCards(); return; }
        const d = this._services.activities.data(kind);
        if (this._page?.hooks.update && d && this._page.hooks.update(d) !== false) return;
        this._go(this.state, this._cardOpts(this.state));
    }

    _noteUse(state) {
        this._usage.record(state, Date.now());
        this._settings?.set_string('panel-usage', this._usage.toJSON());
    }

    _noteOrigin() {
        if (['search', 'apps'].includes(this.state)) this._backTo = 'search';
        else if (!CARDS.includes(this.state)) this._backTo = null;
    }

    _cardOpts(state) {
        const svc = this._services, kind = {mediaCard: 'media', navCard: 'nav', timerCard: 'timer'}[state];
        const data = kind ? svc.activities.data(kind) : null;
        if (state === 'calendarCard') return svc.calendar?.size() ?? {};
        return {notice: Boolean(svc.downloads.notice), downloads: svc.activities.data('downloads')?.downloads?.length ?? 0,
            running: kind ? Boolean(data) : true, eta: Boolean(data?.eta), entries: svc.clip?.history.length ?? 0};
    }

    destroy() {
        this._release();
        if (this._paintId) global.stage.disconnect(this._paintId);
        this._paintId = 0;
        if (this._paintIdle) GLib.Source.remove(this._paintIdle);
        this._paintIdle = 0;
        this._paintFns = [];
        if (this._warmId) GLib.Source.remove(this._warmId);
        if (this._rewarmId) GLib.Source.remove(this._rewarmId);
        if (this._dropId) GLib.Source.remove(this._dropId);
        if (this._dropPaint) global.stage.disconnect(this._dropPaint);
        if (this._focusId) GLib.Source.remove(this._focusId);
        this._focusId = 0;
        this._dropPaint = 0;
        if (this._prepId) GLib.Source.remove(this._prepId);
        this._appSys.disconnect(this._installedId);
        for (const id of this._toastIds) GLib.Source.remove(id);
        if (this._scrimId) this._s.scrim.disconnect(this._scrimId);
        this._scrimId = 0;
        this.tooltip.destroy();
        for (const p of this._cache.values()) p.destroy();
        if (this._page && !this._page.cacheKey) this._page.destroy();
    }
}
