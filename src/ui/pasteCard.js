import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {ICON} from '../model/icons.js';
import {caseOptions, detect, hasSecrets, suggest} from '../model/pasteAs.js';
import {icon} from './icon.js';
import {MUTED, cardHead, enters, hbox, pillButton, rowButton, text, vbox} from './widgets.js';

const TYPE_LABEL = {json: 'JSON', curl: 'cURL', table: 'Table', identifier: 'Identifier', text: 'Text'};
const oneLine = s => s.replace(/\s+/g, ' ').trim();
const CENTER = Clutter.ActorAlign.CENTER;

/** Run a transform; a transform that cannot handle this text must not break the card. */
function run(option) {
    try { return option.apply(); } catch (e) { console.warn(`guava-launcher: paste as ${option.id}: ${e.message}`); return null; }
}

/** A small tinted tag (detected type). The label is centred in a fixed-height bin, since St labels do not centre vertically. */
function chip(label) {
    return new St.Bin({style_class: 'gl-chip', y_align: CENTER, child: new St.Label({text: label, y_align: CENTER, x_align: CENTER})});
}

export function buildPastePage({island, sz, services, text: clipText}) {
    const p = vbox('padding: 16px 18px;');
    p.set_size(sz.w, sz.h);
    p.can_focus = true;
    p.reactive = true;
    const type = detect(clipText);
    const secrets = hasSecrets(clipText);

    p.add_child(cardHead(island, 'Paste as', {right: chip(`${TYPE_LABEL[type]}${secrets ? ' · secrets' : ''}`)}));

    // One line of the clipboard; a hovered format shows its result there
    const box = text(oneLine(clipText), {size: 12, color: MUTED, mono: true, ellipsize: true, extra: 'padding: 0 8px; margin-bottom: 8px;'});
    box.set_height(20);
    p.add_child(box);
    const preview = option => {
        const out = option && run(option);
        box.text = oneLine(out ?? clipText);
    };

    const choose = option => {
        const out = run(option);
        if (out == null) { island.toast('Could not convert'); return; }
        island.collapse();
        services.clip.pasteInto(out);
        island.queueToast(`Pasted as ${option.label}`);
    };

    const options = suggest(clipText);
    const rows = vbox('');
    for (const o of options) {
        const b = hbox('spacing: 10px;');
        b.x_expand = true;
        const label = text(o.label, {size: 13, ellipsize: true});
        label.x_expand = true;
        b.add_child(label);
        b.add_child(text(o.shortcut, {size: 11, color: 'rgba(235,235,245,0.4)', mono: true}));
        const row = rowButton({h: 34, radius: 10, child: b, name: `${o.label} (${o.shortcut})`, onClick: () => choose(o)});
        row.connect('notify::hover', () => preview(row.hover ? o : null));
        row.connect('key-focus-in', () => preview(o));
        row.connect('key-focus-out', () => preview(null));
        rows.add_child(enters(row, 'row', rows.get_n_children()));
    }
    p.add_child(rows);

    const cases = caseOptions(clipText);
    if (cases.length) {
        const r = hbox('spacing: 6px; padding: 0 8px;');
        r.set_height(36);
        r.add_child(text('Case', {size: 12, color: MUTED, extra: 'margin-right: 2px;'}));
        for (const c of cases) {
            const b = pillButton({label: c.label, h: 28, padX: 10, size: 12, weight: 400, onClick: () => choose(c)});
            b.connect('notify::hover', () => preview(b.hover ? c : null));
            b.connect('key-focus-in', () => preview(c));
            r.add_child(b);
        }
        p.add_child(r);
    }

    const hb = hbox('spacing: 10px;');
    hb.x_expand = true;
    hb.add_child(icon(ICON.clipboard, {size: 16, color: MUTED, y_align: CENTER}));
    const hl = text('Clipboard', {size: 13});
    hl.x_expand = true;
    hb.add_child(hl);
    hb.add_child(icon(ICON.forward, {size: 16, color: MUTED, y_align: CENTER}));
    const hist = rowButton({h: 34, radius: 10, child: hb, name: 'Clipboard', onClick: () => island.openClipboard()});
    hist.style += ' margin-top: 8px;';
    p.add_child(hist);

    p.connect('key-press-event', (_a, ev) => {
        if (!(ev.get_state() & Clutter.ModifierType.CONTROL_MASK)) return Clutter.EVENT_PROPAGATE;
        const i = ev.get_key_symbol() - Clutter.KEY_1;
        if (i >= 0 && i < options.length) { choose(options[i]); return Clutter.EVENT_STOP; }
        return Clutter.EVENT_PROPAGATE;
    });
    return p;
}
