import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {formatClock, turnGlyph} from '../model/activities.js';
import {DESK, desktopGrid, fitInto} from '../model/desktopGrid.js';
import {noticeTitle, tileColor} from '../model/pillPeeks.js';
import {ICON, ORBS} from '../model/icons.js';
import {artStyle, artUri} from './coverArt.js';
import {picture, setPicture} from './picture.js';
import {icon} from './icon.js';
import {RoundEffect} from './shader.js';
import {MUTED, busyBar, cardHead, hbox, iconButton, pillButton, pressable, progress, rollingDigits, rowButton, text, vbox} from './widgets.js';

const CENTER = Clutter.ActorAlign.CENTER;

/** Album art (local or downloaded, coverArt.js), or a warm gradient while there is none. */
function coverArt(url, size, radius) {
    const art = new St.Bin({width: size, height: size, y_align: CENTER});
    let want = null;
    art.setUrl = u => {
        if (u === want) return;
        want = u;
        let shown = false;
        artUri(u, uri => {
            if (want !== u || !uri) return;
            shown = Boolean(picture(uri, {w: size, h: size, radius}));
            setPicture(art, uri, {w: size, h: size, radius});
            if (shown) art.set_style(`border-radius: ${radius}px;`);
        });
        if (!shown) { art.set_style(artStyle(null, radius)); if (!u) setPicture(art, null, {w: size, h: size}); }
    };
    art.setUrl(url);
    return art;
}

function card(sz, padding = '16px 18px') {
    const box = vbox(`padding: ${padding};`);
    box.set_size(sz.w, sz.h);
    return box;
}

function tile(kind, glyph, fg, size, stroke) {
    return new St.Bin({width: 56, height: 56, y_align: CENTER, style: `background-color: ${ORBS[kind].bg}; border-radius: 16px;`,
        child: icon(glyph, {size, color: fg, stroke, fill: true})});
}

function emptyHead(island, line) {
    return cardHead(island, line);
}

/** A round transport button: 44 px soft, or 52 px white. */
function ib(glyph, label, onClick, big = false) {
    return iconButton({glyph, variant: big ? 'solid' : 'soft', size: big ? 52 : 44, iconSize: big ? 20 : 18, color: big ? '#000000' : '#ffffff', label, onClick});
}

function ibText(str, label, onClick) {
    const b = new St.Button({style_class: 'gl-btn gl-btn-soft', label: str, can_focus: true, accessible_name: label,
        style: 'width: 44px; height: 44px; border-radius: 22px; font-size: 13pt; color: #ffffff;'});
    b.connect('clicked', onClick);
    return pressable(b);
}

function mediaCard({island, sz, services}) {
    const d = services.activities.data('media');
    const page = card(sz);
    page.hooks = {};
    if (!d) {
        page.add_child(emptyHead(island, 'Nothing is playing'));
        page.add_child(text('Music and videos from any player show here.', {size: 13, color: MUTED}));
        return page;
    }
    page.add_child(cardHead(island, 'Now playing'));
    const row = hbox('spacing: 10px;');
    row.set_height(56);
    const art = coverArt(d.art, 56, 14);
    const artBtn = pressable(new St.Button({style_class: 'gl-art-btn', can_focus: true, reactive: true, accessible_name: 'Open the player', child: art,
        y_align: CENTER}));
    artBtn.connect('clicked', () => { island.collapse(); services.mpris.raise(app => island.opening?.(app)); });
    row.add_child(artBtn);
    page.hooks.art = art; // the pill's cover art flies into it when the card opens from the compact pill
    const col = vbox('spacing: 2px;');
    col.x_expand = true;
    col.y_align = CENTER;
    const title = text(d.title ?? '', {size: 15, weight: 600, ellipsize: true});
    const artist = text([d.artist, d.album].filter(Boolean).join(' · '), {size: 12, color: 'rgba(235,235,245,0.6)', ellipsize: true});
    col.add_child(title);
    col.add_child(artist);
    row.add_child(col);
    page.add_child(row);

    const bar = progress(0, '#ffffff', {h: 4, track: 'rgba(255,255,255,0.22)'});
    bar.style += ' margin: 14px 0 10px 0;';
    page.add_child(bar);

    const ctl = hbox('spacing: 18px;');
    ctl.x_align = CENTER;
    ctl.set_height(52);
    ctl.add_child(ib(ICON.prev, 'Previous track', () => services.mpris.command('Previous')));
    const play = ib(d.playing ? ICON.pause : ICON.play, 'Play or pause', () => services.mpris.command('PlayPause'), true);
    ctl.add_child(play);
    ctl.add_child(ib(ICON.next, 'Next track', () => services.mpris.command('Next')));
    page.add_child(ctl);

    // MPRIS does not signal position: poll once a second while the card is mapped (a parked card is mapped at opacity 0 and polls nothing)
    let cur = d, pos = 0;
    const show = () => {
        const len = cur.length ?? 0;
        bar.setFraction(len ? pos / len : 0);
    };
    const poll = () => services.mpris.position(p => { if (page.get_stage()) { pos = p; show(); } });
    poll();
    const tick = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1000, () => { if (page.mapped && page.get_paint_opacity() > 0) poll(); return GLib.SOURCE_CONTINUE; });
    page.connect('destroy', () => GLib.Source.remove(tick));

    page.hooks.update = nd => {
        const playingChanged = nd.playing !== cur.playing;
        cur = nd;
        title.text = nd.title ?? '';
        artist.text = [nd.artist, nd.album].filter(Boolean).join(' · ');
        art.setUrl(nd.art);
        if (playingChanged) play.set_child(icon(nd.playing ? ICON.pause : ICON.play, {size: 20, color: '#000000', fill: true}));
        poll();
    };
    return page;
}

function navCard({island, sz, services}) {
    const d = services.activities.data('nav');
    const page = card(sz);
    page.hooks = {};
    if (!d) {
        page.add_child(emptyHead(island, 'No navigation running'));
        page.add_child(text('Apps can publish a route with org.guavalauncher.Activities.Publish.', {size: 12, color: MUTED}));
        return page;
    }
    const end = pillButton({label: 'End', h: 28, padX: 12, size: 13, color: '#ff9a8d',
        onClick: () => { services.activities.end('nav'); services.refresh(); island.collapse(); }});
    page.add_child(cardHead(island, 'Navigation', {right: end}));
    const row = hbox('spacing: 12px;');
    row.set_height(56);
    const navTile = tile('nav', turnGlyph(d.instruction), '#ffffff', 32);
    row.add_child(navTile);
    const col = vbox('');
    col.x_expand = true;
    col.y_align = CENTER;
    const big = text(d.distance ?? '', {size: 24, weight: 600});
    const line = text(d.instruction ?? '', {size: 13, color: MUTED, ellipsize: true});
    col.add_child(big);
    col.add_child(line);
    row.add_child(col);
    page.add_child(row);
    if (d.eta) page.add_child(text(d.eta, {size: 13, color: MUTED, extra: 'height: 24px;'}));
    page.hooks.update = nd => { big.text = nd.distance ?? ''; line.text = nd.instruction ?? ''; navTile.child.setGlyph(turnGlyph(nd.instruction)); };
    return page;
}

/** Timer: big digits, −1 / pause / +1; with no timer, four presets. */
function timerCard({island, sz, services}) {
    const d = services.activities.data('timer');
    const page = card(sz);
    page.hooks = {};
    if (!d) {
        page.add_child(emptyHead(island, 'Timer'));
        const row = hbox('spacing: 8px;');
        row.set_height(32);
        for (const m of [1, 5, 10, 25]) row.add_child(pillButton({label: `${m} min`, h: 32, padX: 14, size: 13, onClick: () => services.timer.start(m * 60)}));
        page.add_child(row);
        return page;
    }
    const cancel = pillButton({label: 'Cancel', h: 28, padX: 12, size: 13, color: '#ff9a8d', onClick: () => { services.timer.cancel(); island.collapse(); }});
    page.add_child(cardHead(island, d.label ?? 'Timer', {right: cancel}));
    const digits = rollingDigits(d.remaining);
    page.add_child(digits);
    const ctl = hbox('spacing: 14px; margin-top: 12px;');
    ctl.x_align = CENTER;
    ctl.set_height(52);
    ctl.add_child(ibText('−1', 'Minus one minute', () => services.timer.add(-60)));
    const pause = ib(d.running === false ? ICON.play : ICON.pause, 'Pause or resume', () => services.timer.toggle(), true);
    ctl.add_child(pause);
    ctl.add_child(ibText('+1', 'Plus one minute', () => services.timer.add(60)));
    page.add_child(ctl);
    let running = d.running !== false;
    page.hooks.update = nd => {
        digits.set(nd.remaining);
        const r = nd.running !== false;
        if (r !== running) { running = r; pause.set_child(icon(r ? ICON.pause : ICON.play, {size: 20, color: '#000000', fill: true})); }
    };
    return page;
}

/** Notifications and downloads; Clear ends the activity. */
function downloadsCard({island, sz, services}) {
    const downloads = (services.activities.data('downloads')?.downloads ?? []).slice(0, 2);
    const notice = services.downloads.notice;
    const page = card(sz);
    page.hooks = {};
    page.add_child(cardHead(island, 'Downloads', {right: pillButton({label: 'Clear', h: 28, padX: 12, size: 13, weight: 400, onClick: () => { services.downloads.clear(); island.collapse(); }})}));
    if (notice) {
        const row = hbox('margin-bottom: 8px; padding: 0 10px; spacing: 12px; border-radius: 14px; background-color: rgba(255,255,255,0.08);');
        row.set_height(56);
        row.add_child(new St.Bin({width: 34, height: 34, y_align: CENTER, style: 'background-color: rgba(110, 168, 254, 0.7); box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.28), inset 0 0 0 1px rgba(255, 255, 255, 0.12); border-radius: 17px;',
            child: text((notice.title || '?').slice(0, 1).toUpperCase(), {size: 15, weight: 600, color: '#0b1a33'})}));
        const col = vbox('');
        col.x_expand = true;
        col.y_align = CENTER;
        col.add_child(text(notice.title, {size: 14, weight: 600, ellipsize: true}));
        col.add_child(text(notice.body, {size: 13, color: MUTED, ellipsize: true}));
        row.add_child(col);
        row.add_child(pillButton({label: 'Dismiss', h: 30, padX: 12, size: 13, weight: 400, onClick: () => services.downloads.dismissNotice()}));
        page.add_child(row);
    }
    page.add_child(text('IN PROGRESS', {size: 11, weight: 600, color: MUTED, extra: 'height: 22px;'}));
    if (!downloads.length) page.add_child(text('No downloads in progress', {size: 13, color: '#d1d5db', extra: 'height: 48px;'}));
    const sizes = [];
    for (const f of downloads) {
        const item = vbox('spacing: 6px;');
        item.set_height(48);
        const line = hbox('');
        line.y_align = CENTER;
        const name = text(f.name, {size: 13, ellipsize: true});
        name.x_expand = true;
        line.add_child(name);
        const size = text(`${(f.size / 1048576).toFixed(1)} MB`, {size: 13, color: MUTED, tabular: true});
        sizes.push(size);
        line.add_child(size);
        item.add_child(new St.Widget({y_expand: true}));
        item.add_child(line);
        item.add_child(busyBar('#b9a4ff', {h: 5}));
        item.add_child(new St.Widget({y_expand: true}));
        page.add_child(item);
    }
    // Progress ticks update the page in place; another file or notice needs a new page (false = rebuild)
    const shape = (list, n) => JSON.stringify([list.slice(0, 2).map(f => f.name), Boolean(n)]);
    const built = shape(downloads, notice);
    page.hooks.update = nd => {
        const list = nd?.downloads ?? [];
        if (shape(list, services.downloads.notice) !== built) return false;
        list.slice(0, 2).forEach((f, i) => { sizes[i].text = `${(f.size / 1048576).toFixed(1)} MB`; });
        return true;
    };
    return page;
}

function recCard({island, sz, services}) {
    const d = services.activities.data('rec');
    const page = card(sz);
    page.hooks = {};
    page.add_child(cardHead(island, 'Screen recording'));
    const row = hbox('spacing: 10px; padding: 4px 8px;');
    row.set_height(52);
    const dot = new St.Widget({width: 12, height: 12, y_align: CENTER, style: 'border-radius: 6px; background-color: #ff453a;'});
    row.add_child(dot);
    const time = text(formatClock(d?.seconds ?? 0), {size: 22, weight: 600, tabular: true});
    time.y_align = CENTER;
    time.x_expand = true;
    row.add_child(time);
    const stop = pillButton({label: 'Stop', h: 32, padX: 14, size: 13, weight: 600, color: '#000000', onClick: () => { island.collapse(); services.recorder?.stop(); }});
    stop.set_style(`${stop.get_style()} background-color: #ffffff;`);
    row.add_child(stop);
    page.add_child(row);
    const blink = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 700, () => { dot.opacity = dot.opacity ? 0 : 255; return GLib.SOURCE_CONTINUE; });
    page.connect('destroy', () => GLib.Source.remove(blink));
    page.hooks.update = nd => { time.text = formatClock(nd.seconds ?? 0); };
    return page;
}

function quickSettingsCard({island, sz, services}) {
    const qs = services.quickSettings;
    const page = card(sz);
    page.hooks = {};
    const battery = qs.battery();
    page.add_child(cardHead(island, 'Quick settings', {right: battery != null ? text(`Battery ${battery}%`, {size: 13, color: MUTED}) : null}));
    const grid = hbox('spacing: 10px;');
    grid.set_height(64);
    for (const t of qs.toggles()) {
        const b = new St.Button({style_class: 'gl-toggle', toggle_mode: true, checked: t.get(), can_focus: true, accessible_name: t.name, width: 113});
        const inner = vbox('spacing: 4px;');
        inner.x_align = CENTER;
        inner.y_align = CENTER;
        inner.add_child(icon(t.icon, {size: 22, color: '#ffffff', x_align: CENTER}));
        inner.add_child(text(t.name, {size: 12, weight: 500, extra: 'text-align: center;'}));
        b.set_child(inner);
        b.connect('clicked', () => t.set(b.checked));
        grid.add_child(b);
    }
    page.add_child(grid);
    for (const [s, margin] of [[qs.volume(), 10], [qs.brightness(), 0]]) {
        const row = hbox(`spacing: 12px; margin-top: ${margin}px;`);
        row.set_height(40);
        row.add_child(icon(s.icon, {size: 20, color: '#c3cbd3', y_align: CENTER}));
        s.slider.style_class = 'gl-slider';
        s.slider.y_align = CENTER;
        row.add_child(s.slider);
        page.add_child(row);
    }
    return page;
}

/** A notification's 28 px tile: the app icon, else its initial on the app colour. */
function noticeTile(ev) {
    const name = ev.app || ev.title || '?';
    if (ev.gicon) return new St.Icon({gicon: ev.gicon, icon_size: 28, y_align: CENTER});
    return new St.Bin({width: 28, height: 28, y_align: CENTER, style: `border-radius: 8px; background-color: ${ev.tint ?? tileColor(name)};`,
        child: text(name[0].toUpperCase(), {size: 12, weight: 700, extra: 'text-align: center;'})});
}

function inboxCard({island, sz, services}) {
    const inbox = services.inbox;
    const page = card(sz);
    page.hooks = {};
    const right = hbox('spacing: 6px;');
    const dnd = pillButton({label: 'Do Not Disturb', h: 32, padX: 14, size: 13, weight: 600, onClick: () => { inbox.setDnd(!inbox.dnd()); sync(); }});
    const clear = pillButton({label: 'Clear', h: 32, padX: 14, size: 13, weight: 600, onClick: () => { inbox.clear(); island.collapse(); }});
    right.add_child(dnd);
    right.add_child(clear);
    page.add_child(cardHead(island, 'Notifications', {right}));
    const sync = () => dnd.set_style(`height: 32px; padding: 0 14px; border-radius: 16px; font-size: 10.5pt; font-weight: 600; color: #ffffff; background-color: ${inbox.dnd() ? '#0a84ff' : 'rgba(255,255,255,0.12)'};`);
    sync();
    clear.set_style('height: 32px; padding: 0 14px; border-radius: 16px; font-size: 10.5pt; font-weight: 600; color: #ffffff; background-color: rgba(255,255,255,0.12);');
    const list = inbox.list().slice(0, 6);
    if (!list.length) {
        const empty = text('No notifications', {size: 12, color: 'rgba(235,235,245,0.6)', extra: 'text-align: center;'});
        empty.x_align = CENTER;
        empty.style += ' padding-top: 40px;';
        page.add_child(empty);
        return page;
    }
    const nowMs = GLib.get_monotonic_time() / 1000;
    for (const ev of list) {
        const row = hbox('spacing: 10px;');
        row.x_expand = true;
        row.add_child(noticeTile(ev));
        const col = vbox('spacing: 1px;');
        col.x_expand = true;
        col.y_align = CENTER;
        col.add_child(text(noticeTitle(ev), {size: 13, weight: 600, ellipsize: true}));
        if (ev.body) col.add_child(text(ev.body, {size: 12, color: 'rgba(235,235,245,0.6)', ellipsize: true}));
        row.add_child(col);
        row.add_child(text(`${Math.max(0, Math.round((nowMs - (ev.t ?? nowMs)) / 60000))}m`, {size: 12, color: 'rgba(235,235,245,0.6)'}));
        page.add_child(rowButton({h: 44, radius: 12, child: row, name: noticeTitle(ev), onClick: () => {
            island.collapse();
            try { ev.onOpen?.(); } catch (e) { console.warn(`guava-launcher: open notification: ${e.message}`); }
        }}));
    }
    return page;
}

/** GNOME's notifications and calendar, lent by ui/calendarCard.js for as long as the card shows. */
function calendarCard({island, sz, services}) {
    const page = card(sz, '14px');
    page.hooks = {};
    page.add_style_class_name('guava-datemenu');
    page.add_child(cardHead(island, 'Notifications'));
    const area = services.calendar?.take();
    if (area) {
        page.add_child(area);
        // Give the lent area back before the card's children are destroyed
        page.connect('destroy', () => services.calendar.giveBack(page));
    }
    page.hooks.refresh = () => services.calendar?.today();
    return page;
}

/** Hidden windows: live window pictures (model/desktopGrid.js); page.hooks.cells feeds the windows' flight back. */
function desktopCard({island, sz, services}) {
    const wins = services.activities.data('desktop')?.windows ?? [];
    const page = card(sz);
    page.hooks = {};
    const n = wins.length;
    page.add_child(cardHead(island, n === 1 ? '1 hidden window' : `${n} hidden windows`, {right: pillButton({label: 'Show all', h: 28, padX: 12, size: 13, weight: 400,
        onClick: () => { services.actions.restoreDesktop(null, page.hooks.cells ?? []); island.collapse(); }})}));
    const grid = new St.Widget({layout_manager: new Clutter.FixedLayout(), width: DESK.w, height: DESK.h});
    page.add_child(grid);
    const boxes = desktopGrid(n);
    const cells = [];
    const order = boxes.map((b, i) => i).filter(i => boxes[i].s > 0).sort((a, b) => boxes[a].z - boxes[b].z);
    for (const i of order) {
        const w = wins[i], b = boxes[i], actor = w.get_compositor_private();
        if (!actor) continue;
        const fr = w.get_frame_rect();
        const f = fitInto({x: DESK.inset, y: DESK.inset, w: b.w - 2 * DESK.inset, h: b.h - 2 * DESK.inset}, fr.width, fr.height);
        const cell = new St.Button({style_class: 'gl-desk-cell', can_focus: true, reactive: true, x: Math.round(b.x), y: Math.round(b.y),
            width: Math.round(b.w), height: Math.round(b.h), accessible_name: w.get_title() ?? 'Window'});
        cell.set_pivot_point(0.5, 0);
        cell.set_scale(b.s, b.s);
        // The window actor scaled so its frame fills the fitted box (shadows clipped off)
        const pic = new St.Widget({layout_manager: new Clutter.FixedLayout(), clip_to_allocation: true, x: Math.round(f.x), y: Math.round(f.y),
            width: Math.round(f.w), height: Math.round(f.h), style_class: 'gl-desk-pic'});
        const k = f.w / Math.max(1, fr.width);
        const clone = new Clutter.Clone({source: actor, x: (actor.x - fr.x) * k, y: (actor.y - fr.y) * k, scale_x: k, scale_y: k});
        pic.add_child(clone);
        const round = new RoundEffect();
        round.setFloat('u_size', Math.round(f.w), Math.round(f.h));
        round.setFloat('u_r', DESK.radius);
        pic.add_effect(round);
        cell.add_child(pic);
        cell.connect('clicked', () => { services.actions.restoreDesktop(w, cells); island.collapse(); });
        grid.add_child(cell);
        const entry = {win: w, pic, k, index: i, gone: false};
        // Show desktop's flights read the pictures after the card may have closed: a destroyed picture is marked, never touched
        pic.connect('destroy', () => { entry.gone = true; });
        cells.push(entry);
    }
    if (n > 4) {
        const b = boxes[3];
        const more = text(`+${n - 4}`, {size: 12, weight: 600, extra: 'padding: 2px 8px; border-radius: 10px; background-color: rgba(0,0,0,0.55);'});
        more.set_position(Math.round(b.x + b.w - DESK.inset - 48), Math.round(b.y + b.h - DESK.inset - 28));
        grid.add_child(more);
    }
    page.hooks.cells = cells;
    const ids = wins.map(w => w.get_id()).join(',');
    page.hooks.update = nd => (nd?.windows ?? []).map(w => w.get_id()).join(',') === ids;
    return page;
}

const BUILDERS = {
    desktopCard,
    inbox: inboxCard,
    calendarCard,
    mediaCard,
    navCard,
    timerCard,
    downloadsCard,
    recCard,
    quickSettings: quickSettingsCard,
};
export const cardPage = (state, args) => BUILDERS[state](args);
export const CARD_FOR = {media: 'mediaCard', nav: 'navCard', timer: 'timerCard', downloads: 'downloadsCard', rec: 'recCard', desktop: 'desktopCard'};
