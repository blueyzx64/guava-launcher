import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {CLIP, describe} from '../model/clipHistory.js';
import {ICON} from '../model/icons.js';
import {detect} from '../model/pasteAs.js';
import {panelSize} from '../model/panelSize.js';
import {PILL} from '../model/pillTokens.js';
import {icon} from './icon.js';
import {MUTED, cardHead, enters, hbox, iconButton, pillButton, rowButton, text, vbox} from './widgets.js';
import {setPicture} from './picture.js';

const CENTER = Clutter.ActorAlign.CENTER;
const EMPTY_H = 112;
const TYPE_LABEL = {json: 'JSON', curl: 'cURL', table: 'Table', identifier: 'Identifier', text: 'Text'};

const ago = at => {
    const m = Math.max(0, Math.round((Date.now() - (at ?? Date.now())) / 60000));
    if (m < 1) return 'now';
    if (m < 60) return `${m}m`;
    const h = Math.round(m / 60);
    return h < 24 ? `${h}h` : `${Math.round(h / 24)}d`;
};

/** An entry's 32 px tile: the picture itself, or a glyph. */
export function clipTile(e, size = 32) {
    if (e.kind === 'image') {
        const r = Math.round(size / 4);
        const tile = new St.Widget({width: size, height: size, y_align: CENTER, style: `background-color: rgba(255,255,255,0.10); border-radius: ${r}px;`});
        // Decoded at the tile's size out of the Shell (ui/picture.js)
        if (e.path) setPicture(tile, GLib.filename_to_uri(e.path, null), {w: size, h: size, radius: r});
        return tile;
    }
    const glyph = e.kind === 'files' ? ICON.file : ICON.clipboard;
    return new St.Bin({width: size, height: size, y_align: CENTER, style: `background-color: rgba(255,255,255,0.10); border-radius: ${Math.round(size / 4)}px;`,
        child: icon(glyph, {size: Math.round(size / 2), color: '#e1e6ea', x_align: CENTER, y_align: CENTER})});
}

const meta = e => {
    if (e.kind === 'text') return `${TYPE_LABEL[detect(e.text)] ?? 'Text'} · ${ago(e.at)}`;
    if (e.kind === 'files') return `${e.uris.length === 1 ? 'File' : `${e.uris.length} files`} · ${ago(e.at)}`;
    return `Image · ${ago(e.at)}`;
};

/**
 * The Clipboard card: pinned entries on top, then everything copied, newest first. Clear all keeps the pins.
 */
export function buildClipCard({island, services}) {
    const clip = services.clip;
    const p = vbox('padding: 16px 18px;');
    const clearBtn = pillButton({label: 'Clear all', h: 28, padX: 12, size: 13, weight: 400, onClick: () => clip.clear()});
    p.add_child(cardHead(island, 'Clipboard', {right: clearBtn}));
    const list = vbox('');
    const scroll = new St.ScrollView({style_class: 'gl-scroll', x_expand: true, y_expand: true,
        hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true});
    scroll.set_child(list);
    p.add_child(scroll);

    const row = (e, i) => {
        const r = hbox('spacing: 6px;');
        r.x_expand = true;
        const body = hbox('spacing: 12px;');
        body.x_expand = true;
        body.add_child(clipTile(e));
        const col = vbox('');
        col.x_expand = true;
        col.y_align = CENTER;
        const d = describe(e);
        col.add_child(text(d.line, {size: 13, color: '#e8edf1', ellipsize: true, mono: e.kind === 'text'}));
        const m = text(meta(e), {size: 11, color: MUTED});
        metas.push([m, e]);
        col.add_child(m);
        body.add_child(col);
        r.add_child(rowButton({h: CLIP.row - 4, radius: 10, child: body, name: d.line.slice(0, 40) || d.title, onClick: () => {
            clip.copyBack(e);
            island.collapse();
            island.toast('Copied');
        }}));
        if (e.kind === 'text') r.add_child(iconButton({glyph: ICON.pasteAs, size: 28, iconSize: 14, variant: 'ghost', label: 'Paste as', onClick: () => island.openPaste(e.text)}));
        r.add_child(iconButton({glyph: ICON.pin, size: 28, iconSize: 14, variant: e.pinned ? 'soft' : 'ghost', color: e.pinned ? '#ffd60a' : '#e1e6ea',
            label: e.pinned ? 'Unpin' : 'Pin', onClick: () => clip.pin(e.id, !e.pinned)}));
        r.add_child(iconButton({glyph: ICON.trash, size: 28, iconSize: 14, variant: 'ghost', label: 'Delete', onClick: () => clip.remove(e.id)}));
        r.set_height(CLIP.row);
        return enters(r, 'row', i);
    };

    const empty = () => {
        const b = vbox('spacing: 6px;');
        b.set_height(EMPTY_H);
        b.x_expand = true;
        b.y_expand = true;
        b.y_align = CENTER;
        b.add_child(new St.Widget({y_expand: true}));
        b.add_child(icon(ICON.clipboard, {size: 28, color: MUTED, x_align: CENTER}));
        const t1 = text('Nothing copied yet', {size: 14, weight: 600});
        t1.x_align = CENTER;
        const t2 = text('Text, images and files you copy show up here', {size: 12, color: MUTED});
        t2.x_align = CENTER;
        b.add_child(t1);
        b.add_child(t2);
        b.add_child(new St.Widget({y_expand: true}));
        return b;
    };

    // The rows in sight are made with the card; the rest (up to 50, ~14 actors each) come a few at a time once it has opened,
    // so the opening frames carry only what shows
    let more = 0, later = 0;
    let metas = []; // each row's "Text · 3m" line, kept fresh while the card is parked between openings
    const stopMore = () => { if (more) GLib.Source.remove(more); more = 0; };
    const render = (first = false) => {
        stopMore();
        metas = [];
        list.destroy_all_children();
        const entries = clip.history;
        clearBtn.visible = entries.some(e => !e.pinned);
        if (!entries.length) list.add_child(empty());
        const sz = panelSize('clipboard', {entries: entries.length});
        const inSight = Math.ceil(sz.h / CLIP.row) + 1;
        entries.slice(0, inSight).forEach((e, i) => list.add_child(row(e, i)));
        let next = inSight;
        const add = () => {
            for (const end = Math.min(entries.length, next + 6); next < end; next++) list.add_child(row(entries[next], next));
            if (next < entries.length) return GLib.SOURCE_CONTINUE;
            more = 0;
            return GLib.SOURCE_REMOVE;
        };
        if (next < entries.length) {
            const wait = first ? Math.round(PILL.spring.open.duration * 1000 * St.Settings.get().slow_down_factor) : 0;
            more = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, Math.max(16, wait), () => {
                more = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, add);
                return GLib.SOURCE_REMOVE;
            });
        }
        p.set_size(sz.w, sz.h);
        scroll.set_height(sz.h - 32 - 40);
        if (!first) island.reshape?.(sz, p);
    };
    render(true);
    // The card is kept between openings: open, a change shows at once; parked, the rows are made again later while idle,
    // so a copy's own peek never shares its frames with this work
    const shown = () => island._page?.body === p;
    const stop = clip.watch(() => {
        if (shown()) { render(); return; }
        if (later) return;
        later = GLib.timeout_add(GLib.PRIORITY_LOW, 700, () => { later = 0; render(); return GLib.SOURCE_REMOVE; });
    });
    p.connect('destroy', () => { stop(); stopMore(); if (later) GLib.Source.remove(later); later = 0; });
    p.hooks = {
        // Opening: a pending rebuild happens now; otherwise only the times move on
        refresh: () => {
            if (later) { GLib.Source.remove(later); later = 0; render(true); return; }
            for (const [m, e] of metas) { const t = meta(e); if (m.text !== t) m.text = t; }
        },
    };
    return p;
}
