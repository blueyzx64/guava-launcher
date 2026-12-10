import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GnomeDesktop from 'gi://GnomeDesktop';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as AppFavorites from 'resource:///org/gnome/shell/ui/appFavorites.js';
import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';

import {ICON, SEARCH_ACTIONS, SEARCH_SHORTCUTS} from '../model/icons.js';
import {searchHeight} from '../model/panelSize.js';
import {SEARCH_MODES, matchFiles, matchTools, rowActions, sectionTitle, webSearchUrl} from '../model/search.js';
import {icon} from './icon.js';
import {addAppMenu} from './appContextMenu.js';
import {addDragToTile} from './appDragTile.js';
import {appForUri} from './opening.js';
import {recentFiles} from './recentFiles.js';
import {cardHead, enters, hbox, iconButton, pressable, rowButton, text, vbox} from './widgets.js';

const CENTER = Clutter.ActorAlign.CENTER;
const ROWS = 5, RECENT_MAX = 4;
const DIM = 'rgba(235,235,245,0.45)', KIND = 'rgba(235,235,245,0.4)';

/** Queries that ended in a launch this session, newest first. */
const recent = [];
function remember(q) {
    q = q.trim();
    if (!q) return;
    const i = recent.indexOf(q);
    if (i >= 0) recent.splice(i, 1);
    recent.unshift(q);
    recent.length = Math.min(recent.length, RECENT_MAX);
}

/** An app's (or file's) own icon; an action gets its glyph on a 28 px tile. */
function itemIcon(item) {
    if (item.gicon) return new St.Icon({gicon: item.gicon, icon_size: 28, y_align: CENTER});
    return new St.Bin({width: 28, height: 28, y_align: CENTER, style: 'border-radius: 8px; background-color: rgba(255, 255, 255, 0.14); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.16);',
        child: icon(item.iconName, {size: 16, color: '#f4f6f8', fill: true})});
}

const esc = s => GLib.markup_escape_text(s, -1);

/** The name with the typed part in bold white. */
function nameLabel(name, q) {
    const l = text(name, {size: 14, ellipsize: true});
    const i = q ? name.toLowerCase().indexOf(q.toLowerCase()) : -1;
    if (i >= 0) l.clutter_text.set_markup(`${esc(name.slice(0, i))}<b>${esc(name.slice(i, i + q.length))}</b>${esc(name.slice(i + q.length))}`);
    l.x_expand = true;
    return l;
}

function resultRow(item, q, selected, onActivate, island = null) {
    const box = hbox('spacing: 10px;');
    box.x_expand = true;
    box.add_child(itemIcon(item));
    box.add_child(nameLabel(item.name, q));
    box.add_child(text(item.kind ?? 'Action', {size: 11, color: KIND}));
    const row = rowButton({h: 44, radius: 14, child: box, name: item.name, selected, onClick: onActivate});
    if (item.kind === 'App' && island) {
        addAppMenu(row, item.id, island);
        addDragToTile(row, item.id, island);
    }
    return row;
}

function searchAction(id, island, services) {
    const act = services.actions;
    const close = () => island.collapse();
    switch (id) {
    case 'allApps': return island.openApps();
    case 'media': return island.openCard('mediaCard');
    case 'nav': return island.openCard('navCard');
    case 'timer': return island.openCard('timerCard');
    case 'downloads': return island.openCard('downloadsCard');
    case 'quick': return island.openCard('quickSettings');
    case 'overview': close(); return act.overview();
    case 'desktop': close(); return act.showDesktop();
    case 'ruler': return services.tools.start(services.tools.ruler);
    case 'ocr': return services.tools.start(services.tools.ocr);
    case 'paste': return island.openPaste();
    case 'clipboard': return island.openClipboard();
    case 'emoji': return island.openEmoji();
    case 'screenshot': close(); return act.screenshot();
    case 'color': return services.tools.start(services.tools.color);
    default: throw new RangeError(id);
    }
}

// Words that also find an action
const ACTION_WORDS = {ruler: ['measure'], ocr: ['ocr', 'text', 'capture', 'extract'], paste: ['json', 'format', 'transform'], clipboard: ['clipboard', 'history', 'copied', 'pinned'], screenshot: ['capture', 'screen'],
    quick: ['settings', 'wifi', 'bluetooth'], emoji: ['emoji', 'smiley', 'emoticon'], downloads: ['notifications', 'inbox'], media: ['music', 'player'], desktop: ['desktop', 'windows']};
const actionItems = (island, services) => SEARCH_ACTIONS.map(([id, label, glyph]) => ({id, kind: 'Action', name: label, iconName: glyph,
    words: [...label.toLowerCase().split(/[\s()]+/).filter(Boolean), ...(ACTION_WORDS[id] ?? [])], launch: () => searchAction(id, island, services)}));

export function showInFiles(uri) {
    Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1', 'org.freedesktop.FileManager1', 'ShowItems',
        new GLib.Variant('(ass)', [[uri], '']), null, Gio.DBusCallFlags.NONE, -1, null, (c, res) => {
            try { c.call_finish(res); } catch { Gio.AppInfo.launch_default_for_uri(Gio.File.new_for_uri(uri).get_parent().get_uri(), global.create_app_launch_context(global.get_current_time(), -1)); }
        });
}

function runRowAction(id, item, island, launch) {
    const app = item.kind === 'App' ? Shell.AppSystem.get_default().lookup_app(item.id) : null;
    switch (id) {
    case 'open': return launch(item);
    case 'newWindow':
        if (!app) return launch(item);
        island.collapse();
        return app.open_new_window(-1);
    case 'pin': {
        if (!app) return undefined;
        const favs = AppFavorites.getAppFavorites();
        if (favs.isFavorite(item.id)) { favs.removeFavorite(item.id); island.toast(`Unpinned ${item.name}`); } else { favs.addFavorite(item.id); island.toast(`Pinned ${item.name}`); }
        return undefined;
    }
    case 'show': {
        const uri = item.uri ?? (app?.get_app_info()?.get_filename() ? Gio.File.new_for_path(app.get_app_info().get_filename()).get_uri() : null);
        if (!uri) return undefined;
        island.collapse();
        return showInFiles(uri);
    }
    case 'copy':
        St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, item.name);
        return island.toast('Name copied');
    default: throw new RangeError(id);
    }
}

function keyCap(k) {
    return new St.Label({text: k, style_class: 'gl-kbd', y_align: CENTER});
}

/** Search: built once and kept; hooks.reset(q) sets the query when it opens again. */
export function buildSearchPage({island, sz, services, query, tooltip}) {
    const W = 640, IN = W - 24;
    const page = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: W, height: sz.h});
    page.hooks = {};
    const col = vbox('');
    col.set_position(12, 12);
    col.width = IN;
    page.add_child(col);

    const field = hbox('spacing: 10px; padding: 0 8px;');
    field.set_height(44);
    field.add_child(icon(ICON.search, {size: 18, color: 'rgba(235,235,245,0.6)', y_align: CENTER}));
    const entry = new St.Entry({style_class: 'gl-search-entry', hint_text: 'Search apps, files and tools', can_focus: true, x_expand: true, y_align: CENTER,
        text: query, accessible_name: 'Search'});
    field.add_child(entry);
    const clock = new GnomeDesktop.WallClock({time_only: true});
    const time = text(clock.clock.trim(), {size: 13, weight: 600, color: DIM, tabular: true});
    time.y_align = CENTER;
    const clockId = clock.connect('notify::clock', () => { time.text = clock.clock.trim(); });
    page.connect('destroy', () => clock.disconnect(clockId));
    field.add_child(time);
    const tools = hbox('spacing: 6px;');
    tools.y_align = CENTER;
    for (const [i, id] of SEARCH_SHORTCUTS.entries()) {
        const [, label, glyph] = SEARCH_ACTIONS.find(a => a[0] === id);
        const button = iconButton({glyph, size: 32, iconSize: 15, variant: 'chip', label, tooltip, onClick: () => searchAction(id, island, services)});
        // The ruler is experimental: it shows only while its setting is on
        if (id === 'ruler') services.settings.bind('screen-ruler', button, 'visible', Gio.SettingsBindFlags.GET);
        tools.add_child(enters(button, 'icon', i));
    }
    field.add_child(tools);
    // Ctrl+1..4 switch the mode (Apps, Files, Actions, Clipboard); the section title names the one in use
    let mode = -1;
    col.add_child(field);

    const chips = hbox('spacing: 6px; padding: 4px 8px;');
    chips.set_height(32);
    col.add_child(chips);
    const sect = text('SUGGESTIONS', {size: 11, weight: 600, color: DIM, extra: 'padding: 0 8px;'});
    sect.set_height(24);
    col.add_child(sect);
    const list = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: IN});
    const selPill = new St.Widget({style_class: 'gl-selpill', width: IN, height: 44, opacity: 0});
    const rows = vbox('');
    rows.width = IN;
    list.add_child(selPill);
    list.add_child(rows);
    col.add_child(list);

    const foot = hbox('spacing: 14px;');
    foot.style_class = 'gl-search-foot';
    foot.width = IN;
    const footL = text('', {size: 11, color: 'rgba(235,235,245,0.5)', ellipsize: true});
    footL.x_expand = true;
    foot.add_child(footL);
    const open = hbox('spacing: 5px;');
    open.add_child(keyCap('↵'));
    open.add_child(text('Open', {size: 11, color: 'rgba(235,235,245,0.5)'}));
    foot.add_child(open);
    const acts = hbox('spacing: 4px;');
    acts.add_child(keyCap('Ctrl'));
    acts.add_child(keyCap('K'));
    acts.add_child(text('Actions', {size: 11, color: 'rgba(235,235,245,0.5)', extra: 'padding-left: 1px;'}));
    foot.add_child(acts);
    page.add_child(foot);

    const akp = vbox('padding: 6px; spacing: 0;');
    akp.style_class = 'gl-akp';
    akp.width = 250;
    akp.visible = false;
    akp.set_pivot_point(1, 1);
    page.add_child(akp);
    let akpItems = [], akpSel = 0;

    let results = [], sel = 0;
    let pillAt = -1;
    const select = i => {
        sel = i;
        const y = sel * 44;
        if (pillAt < 0) { selPill.remove_all_transitions(); selPill.translation_y = y; } else if (y !== selPill.translation_y) selPill.ease({translation_y: y, duration: 180, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
        pillAt = y;
        const on = results.length ? 255 : 0;
        if (selPill.opacity !== on) selPill.opacity = on;
        footL.text = results[sel]?.name ?? '';
        if (akp.visible) fillAkp();
    };
    const launch = item => {
        remember(entry.get_text());
        if (item.kind !== 'Action') island.collapse();
        const running = item.running?.() ?? false;
        item.launch();
        if (item.kind !== 'Action') island.launched?.();
        if (item.kind === 'App') island.opening?.({name: item.name, gicon: item.gicon, running});
        else if (item.kind === 'File' && item.uri) island.opening?.(appForUri(item.uri));
    };
    const act = id => { const item = results[sel]; if (!item) return; closeAkp(false); runRowAction(id, item, island, launch); };
    const akpSelect = i => {
        akpSel = Math.max(0, Math.min(akpItems.length - 1, i));
        akp.get_children().forEach((r, j) => (j === akpSel ? r.add_style_class_name('gl-akp-on') : r.remove_style_class_name('gl-akp-on')));
    };
    const fillAkp = () => {
        const item = results[sel];
        akp.destroy_all_children();
        akpItems = item ? rowActions(item.kind ?? 'Action', {favorite: item.kind === 'App' && AppFavorites.getAppFavorites().isFavorite(item.id),
            newWindow: item.kind === 'App' ? Shell.AppSystem.get_default().lookup_app(item.id)?.can_open_new_window() ?? false : false}) : [];
        for (const a of akpItems) {
            const r = hbox('');
            r.x_expand = true;
            const l = text(a.label, {size: 13});
            l.x_expand = true;
            r.add_child(l);
            r.add_child(text(a.key, {size: 11, color: 'rgba(235,235,245,0.45)'}));
            const b = new St.Button({style_class: 'gl-akp-row', can_focus: true, accessible_name: a.label, x_expand: true, child: r});
            b.set_height(32);
            b.connect('clicked', () => act(a.id));
            akp.add_child(b);
        }
        akpSelect(0);
        const h = 12 + 32 * akpItems.length;
        akp.set_position(W - 12 - 250, page.height - 44 - h);
    };
    const openAkp = () => {
        if (!results[sel]) return;
        fillAkp();
        akp.remove_all_transitions();
        akp.visible = true;
        akp.opacity = 0;
        akp.set_scale(0.94, 0.94);
        akp.translation_y = 6;
        akp.ease({opacity: 255, duration: 160, mode: Clutter.AnimationMode.EASE_OUT_QUINT});
        akp.ease({scale_x: 1, scale_y: 1, translation_y: 0, duration: 260, mode: Clutter.AnimationMode.EASE_OUT_BACK});
    };
    const closeAkp = (animate = true) => {
        if (!akp.visible) return;
        akp.remove_all_transitions();
        if (!animate) { akp.visible = false; return; }
        akp.ease({opacity: 0, scale_x: 0.94, scale_y: 0.94, translation_y: 6, duration: 100, mode: Clutter.AnimationMode.EASE_OUT_QUAD, onStopped: () => { akp.visible = false; }});
    };
    const allActions = actionItems(island, services);
    const setMode = i => {
        closeAkp(false);
        if (SEARCH_MODES[i].id === 'clipboard') { island.openPaste(); return; }
        mode = mode === i ? -1 : i;
        render();
    };
    const renderChips = () => {
        chips.destroy_all_children();
        chips.visible = recent.length > 0;
        if (!chips.visible) return;
        chips.add_child(text('Recent', {size: 12, color: DIM}));
        for (const r of recent) {
            const b = new St.Button({style_class: 'gl-recent', label: r, can_focus: true, y_align: CENTER, accessible_name: `Search ${r}`});
            b.connect('clicked', () => entry.set_text(r));
            chips.add_child(b);
        }
        chips.add_child(new St.Widget({x_expand: true}));
        const clear = new St.Button({style_class: 'gl-recent-clear', label: 'Clear', can_focus: true, y_align: CENTER, accessible_name: 'Clear recent searches'});
        clear.connect('clicked', () => { recent.length = 0; chipsKey = ''; renderChips(); render(); entry.grab_key_focus(); });
        chips.add_child(clear);
    };
    let sys = {q: null, Setting: [], File: []}, sysCancel = null, sysId = 0;
    const askSystem = q => {
        if (sysId) { GLib.Source.remove(sysId); sysId = 0; }
        sysCancel?.cancel();
        sysCancel = null;
        if (!q || !services.system || sys.q === q) return;
        sysId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 150, () => {
            sysId = 0;
            const c = sysCancel = new Gio.Cancellable();
            services.system.search(q, ROWS, c).then(r => {
                if (c.is_cancelled() || entry.get_text().trim() !== q) return;
                sys = {q, ...r};
                if (r.Setting.length || r.File.length) render();
            }).catch(e => console.warn(`guava-launcher: system search: ${e.message}`));
            return GLib.SOURCE_REMOVE;
        });
    };
    page.connect('destroy', () => { if (sysId) GLib.Source.remove(sysId); sysCancel?.cancel(); });
    const render = () => {
        const q = entry.get_text().trim();
        closeAkp(false);
        rows.destroy_all_children();
        const id = SEARCH_MODES[mode]?.id;
        const ruler = services.settings.get_boolean('screen-ruler');
        const actions = ruler ? allActions : allActions.filter(a => a.id !== 'ruler');
        const got = sys.q === q ? sys : {Setting: [], File: []};
        askSystem(q);
        if (id === 'apps') {
            results = services.apps.search(q, ROWS);
        } else if (id === 'files') {
            const recent = matchFiles(q, recentFiles(), ROWS), seen = new Set(recent.map(f => f.uri));
            results = [...recent, ...got.File.filter(f => !seen.has(f.uri))].slice(0, ROWS);
        } else if (id === 'actions') {
            results = (q ? matchTools(q, actions) : actions).slice(0, ROWS);
        } else if (q) {
            const tools = matchTools(q, actions);
            const apps = services.apps.search(q, ROWS);
            const first = [...apps.slice(0, 2), ...got.Setting.slice(0, 1), ...got.File.slice(0, 1)];
            const more = [...apps.slice(2, ROWS - Math.min(2, tools.length)), ...tools, ...got.Setting.slice(1), ...got.File.slice(1)];
            results = [...first, ...more].slice(0, ROWS);
        } else {
            results = [...services.apps.search('', 2), ...[ruler ? 'ruler' : 'ocr', 'allApps', 'paste'].map(a => actions.find(x => x.id === a))];
        }
        sect.text = sectionTitle(q, results.length, mode).toUpperCase();
        // Hover picks the row; a pointer resting while rows change under it does not
        const rest = global.get_pointer();
        results.forEach((item, i) => {
            const row = resultRow(item, q, false, () => launch(item), island);
            row.connect('notify::hover', () => {
                const [x, y] = global.get_pointer();
                if (row.hover && (x !== rest[0] || y !== rest[1])) select(i);
            });
            rows.add_child(enters(row, 'row', i));
        });
        list.height = Math.max(1, results.length) * 44;
        select(0);
        const h = searchHeight(results.length, chips.visible);
        page.height = h;
        foot.set_position(12, h - 8 - 35);
        island.resize({w: W, h});
    };
    entry.clutter_text.connect('text-changed', render);
    const onEnter = () => {
        if (results[sel]) { launch(results[sel]); return; }
        const q = entry.get_text().trim();
        if (q) { remember(q); island.collapse(); const url = webSearchUrl(q); Gio.AppInfo.launch_default_for_uri(url, global.create_app_launch_context(0, -1)); island.opening?.(appForUri(url)); }
    };
    entry.clutter_text.connect('key-press-event', (_t, ev) => {
        const k = ev.get_key_symbol();
        const ctrl = (ev.get_state() & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const enter = k === Clutter.KEY_Return || k === Clutter.KEY_KP_Enter;
        if (ctrl && (k === Clutter.KEY_k || k === Clutter.KEY_K)) { if (akp.visible) closeAkp(); else openAkp(); return Clutter.EVENT_STOP; }
        if (akp.visible) {
            if (k === Clutter.KEY_Escape) { closeAkp(); return Clutter.EVENT_STOP; }
            if (k === Clutter.KEY_Down) { akpSelect(akpSel + 1); return Clutter.EVENT_STOP; }
            if (k === Clutter.KEY_Up) { akpSelect(akpSel - 1); return Clutter.EVENT_STOP; }
            if (enter) { if (akpItems[akpSel]) act(akpItems[akpSel].id); return Clutter.EVENT_STOP; }
            if (ctrl && (k === Clutter.KEY_c || k === Clutter.KEY_C)) { act('copy'); return Clutter.EVENT_STOP; }
        }
        if (ctrl && k >= Clutter.KEY_1 && k <= Clutter.KEY_4) { setMode(k - Clutter.KEY_1); return Clutter.EVENT_STOP; }
        if (ctrl && enter) { act('newWindow'); return Clutter.EVENT_STOP; }
        if (ctrl && (k === Clutter.KEY_p || k === Clutter.KEY_P)) { act('pin'); return Clutter.EVENT_STOP; }
        if (ctrl && (k === Clutter.KEY_o || k === Clutter.KEY_O)) { act('show'); return Clutter.EVENT_STOP; }
        if (k === Clutter.KEY_Down) { select(Math.min(sel + 1, results.length - 1)); return Clutter.EVENT_STOP; }
        if (k === Clutter.KEY_Up) { select(Math.max(sel - 1, 0)); return Clutter.EVENT_STOP; }
        if (enter) { onEnter(); return Clutter.EVENT_STOP; }
        return Clutter.EVENT_PROPAGATE;
    });
    // GNOME 51's ClutterText can take Return as its own 'activate' before key-press-event reaches us
    entry.clutter_text.connect('activate', () => onEnter());
    page.hooks.akp = akp;
    page.hooks.setMode = setMode;
    page.hooks.entry = entry;
    page.hooks.remember = remember; // tests: a Recent query without launching anything
    let chipsKey = recent.join('\n'), fresh = true;
    const refreshChips = () => { const k = recent.join('\n'); if (k !== chipsKey) { chipsKey = k; renderChips(); fresh = false; } };
    // Opening with the same query and nothing new does no work; a closed page is refreshed while hidden (hooks.refresh)
    const rulerId = services.settings.connect('changed::screen-ruler', () => { fresh = false; });
    page.connect('destroy', () => services.settings.disconnect(rulerId));
    page.hooks.reset = q => {
        refreshChips();
        if (mode !== -1) { mode = -1; fresh = false; }
        closeAkp(false);
        if (entry.get_text() !== q) { entry.set_text(q); fresh = true; return; }
        if (!fresh) { render(); fresh = true; return; }
        island.resize({w: W, h: page.height});
    };
    page.hooks.refresh = () => { fresh = false; refreshChips(); if (entry.get_text() !== '') entry.set_text(''); else render(); fresh = true; };
    renderChips();
    render();
    return page;
}

const COLS = 6, GAP_X = 8, GAP_Y = 14;

/** All apps: a six-column grid of 52 px icons that scrolls. */
export function buildAppsPage({island, sz, services}) {
    const W = 700, IN = W - 24;
    const page = vbox('padding: 12px;');
    page.hooks = {};
    page.set_size(W, sz.h);
    page.add_child(cardHead(island, 'All apps', {back: {label: 'Back to search', onClick: () => island.back()}}));
    const scroll = new St.ScrollView({hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true,
        width: IN, height: sz.h - 24 - 40});
    const grid = vbox(`spacing: ${GAP_Y}px; padding: 4px 8px;`);
    scroll.set_child(grid);
    page.add_child(scroll);
    const cellW = Math.floor((IN - 16 - (COLS - 1) * GAP_X) / COLS);
    const apps = services.apps.all();
    const cells = [];
    for (let i = 0; i < apps.length; i += COLS) {
        const row = hbox(`spacing: ${GAP_X}px;`);
        for (const app of apps.slice(i, i + COLS)) {
            const cell = pressable(new St.Button({style_class: 'gl-app-cell', can_focus: true, accessible_name: app.name, width: cellW}));
            const box = vbox('spacing: 6px;');
            box.add_child(new St.Icon({gicon: app.gicon, icon_size: 52, x_align: CENTER}));
            const label = text(app.name, {size: 11, color: 'rgba(235,235,245,0.8)', ellipsize: true, extra: 'text-align: center;'});
            label.x_align = CENTER;
            label.width = cellW - 8;
            box.add_child(label);
            cell.set_child(box);
            cell.connect('clicked', () => { island.collapse(); const running = app.running?.() ?? false; app.launch(); island.opening?.({name: app.name, gicon: app.gicon, running}); });
            addAppMenu(cell, app.id, island);
            addDragToTile(cell, app.id, island);
            cells.push(cell);
            row.add_child(enters(cell, 'row', Math.min(30, grid.get_n_children() * COLS + row.get_n_children())));
        }
        grid.add_child(row);
    }
    // Arrows walk the grid (Enter or Space opens the focused app); a letter opens the search with it
    const MOVE = {[Clutter.KEY_Left]: -1, [Clutter.KEY_Right]: 1, [Clutter.KEY_Up]: -COLS, [Clutter.KEY_Down]: COLS};
    page.hooks.keys = ev => {
        const k = ev.get_key_symbol();
        if (k in MOVE && cells.length) {
            const cur = cells.findIndex(c => c.has_key_focus());
            const next = cur < 0 ? 0 : Math.max(0, Math.min(cells.length - 1, cur + MOVE[k]));
            cells[next].grab_key_focus();
            ensureActorVisibleInScrollView(scroll, cells[next]);
            return true;
        }
        const mods = ev.get_state() & (Clutter.ModifierType.CONTROL_MASK | Clutter.ModifierType.MOD1_MASK | Clutter.ModifierType.SUPER_MASK);
        const ch = String.fromCodePoint(Clutter.keysym_to_unicode(k) || 0);
        if (!mods && /^[\p{L}\p{N}]$/u.test(ch)) { island.openSearch(ch); return true; }
        return false;
    };
    return page;
}
