import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {addRecent, EMOJI, emojiGroups, emojiRows, searchEmoji} from '../model/emoji.js';
import {panelSize} from '../model/panelSize.js';
import {cardHead, hbox, MUTED, text, vbox} from './widgets.js';

/** The Emoji card: a search field, tabs (recently used, all, then each group) and a grid. A click copies the emoji. */
export function buildEmojiCard({island, services}) {
    const sz = panelSize('emoji');
    const p = vbox('padding: 16px 18px;');
    p.set_size(sz.w, sz.h);
    p.add_child(cardHead(island, 'Emoji'));

    const entry = new St.Entry({style_class: 'gl-emoji-entry', hint_text: 'Search emoji', can_focus: true, height: 36, accessible_name: 'Search emoji'});
    p.add_child(entry);

    const tabs = hbox('spacing: 4px;');
    tabs.set_style('margin: 8px 0; spacing: 4px;');
    p.add_child(tabs);

    const grid = vbox('');
    const scroll = new St.ScrollView({style_class: 'gl-scroll', x_expand: true, height: EMOJI.title + EMOJI.rows * EMOJI.cell,
        hscrollbar_policy: St.PolicyType.NEVER, vscrollbar_policy: St.PolicyType.AUTOMATIC, overlay_scrollbars: true});
    scroll.set_child(grid);
    p.add_child(scroll);

    const recent = () => services.settings.get_strv('emoji-recent');
    const copy = char => {
        services.settings.set_strv('emoji-recent', addRecent(recent(), char));
        island.collapse();
        services.clip.write(char);
    };

    // A view is section titles and rows of emoji. Only enough rows to fill the view exist: as it scrolls, each row that leaves is
    // moved to where the next one comes in and given its emoji, so the whole of "All" costs no more than one screen of it
    const canvas = new St.Widget({x_expand: true});
    grid.add_child(canvas);
    const none = text('', {size: 13, color: MUTED, extra: 'padding: 12px 4px;'});
    canvas.add_child(none);
    const SLOTS = Math.ceil((EMOJI.title + EMOJI.rows * EMOJI.cell) / EMOJI.title) + 2;
    const slots = Array.from({length: SLOTS}, () => {
        const title = text('', {size: 11, weight: 600, color: MUTED, extra: 'padding: 0 4px;'});
        title.set_height(EMOJI.title);
        const box = new St.BoxLayout();
        const cells = Array.from({length: EMOJI.cols}, () => {
            const b = new St.Button({style_class: 'gl-emoji', can_focus: true, width: EMOJI.cell, height: EMOJI.cell});
            b.connect('clicked', () => copy(b._e.char));
            box.add_child(b);
            return b;
        });
        canvas.add_child(title);
        canvas.add_child(box);
        return {title, box, cells, row: -1};
    });
    let rows = [], tops = [0], shown = [];
    const show = (slot, r) => {
        slot.row = r;
        const row = rows[r], isTitle = typeof row === 'string';
        slot.title.visible = isTitle;
        slot.box.visible = !isTitle;
        if (isTitle) {
            slot.title.text = row;
            slot.title.translation_y = tops[r];
            return;
        }
        slot.box.translation_y = tops[r];
        slot.cells.forEach((b, i) => {
            const e = row[i];
            b.visible = Boolean(e);
            if (e && b._e !== e) {
                b._e = e;
                b.label = e.char;
                b.accessible_name = e.name;
            }
        });
    };
    const update = () => {
        const v = scroll.vadjustment.value;
        let first = 0;
        while (first < rows.length - 1 && tops[first + 1] <= v) first++;
        for (let r = first; r < Math.min(rows.length, first + SLOTS); r++) {
            const slot = slots[r % SLOTS];
            if (slot.row !== r) show(slot, r);
        }
    };
    const fill = (sections, empty) => {
        shown = sections.flatMap(s => s.list);
        rows = emojiRows(sections);
        tops = [0];
        for (const row of rows) tops.push(tops.at(-1) + (typeof row === 'string' ? EMOJI.title : EMOJI.cell));
        for (const slot of slots) {
            slot.row = -1;
            slot.title.visible = slot.box.visible = false;
        }
        none.text = empty;
        none.visible = !rows.length;
        canvas.height = rows.length ? tops.at(-1) : EMOJI.cell;
        scroll.vadjustment.value = 0;
        update();
    };
    scroll.vadjustment.connect('notify::value', update);

    const used = () => ({title: 'Recently used', list: recent().map(char => ({char, name: char}))});
    const tabsFor = [
        {tab: '🕘', title: 'Recently used', sections: () => [used()]},
        {tab: 'All', title: 'All', sections: () => [used(), ...emojiGroups()]},
        ...emojiGroups().map(g => ({tab: g.tab, title: g.title, sections: () => [g]})),
    ];
    const buttons = tabsFor.map((t, i) => {
        const b = new St.Button({style_class: 'gl-emoji-tab', label: t.tab, can_focus: true, accessible_name: t.title, x_expand: true, height: 32});
        b.connect('clicked', () => { entry.set_text(''); select(i); });
        tabs.add_child(b);
        return b;
    });
    let drawn = null; // what the grid shows as it was opened: the recently used, or null once anything else is shown
    const select = i => {
        drawn = i === 1 ? recent().join() : null;
        buttons.forEach((b, j) => (i === j ? b.add_style_pseudo_class('checked') : b.remove_style_pseudo_class('checked')));
        fill(tabsFor[i].sections(), 'Nothing used yet');
    };
    const first = 1; // All, which begins with the recently used
    select(first);

    entry.clutter_text.connect('text-changed', () => {
        const q = entry.get_text();
        if (!q.trim()) { select(first); return; }
        drawn = null;
        buttons.forEach(b => b.remove_style_pseudo_class('checked'));
        fill([{title: 'Results', list: searchEmoji(q)}], 'No emoji by that name');
    });
    // Enter takes the first one
    entry.clutter_text.connect('key-press-event', (_a, ev) => {
        const key = ev.get_key_symbol();
        if ((key !== Clutter.KEY_Return && key !== Clutter.KEY_KP_Enter) || !shown.length) return Clutter.EVENT_PROPAGATE;
        copy(shown[0].char);
        return Clutter.EVENT_STOP;
    });
    // The card is kept between openings (building its grid stalls the opening): redrawn only when it would differ
    const refresh = () => {
        if (entry.get_text()) entry.set_text('');
        else if (drawn !== recent().join()) select(first);
        else scroll.vadjustment.value = 0;
    };
    // A font draws each emoji's picture the first time it is laid out, a few milliseconds each in some fonts: done ahead while idle,
    // from the first opening on, so scrolling finds them ready
    let warmId = 0, probe = null;
    const mappedId = p.connect('notify::mapped', () => {
        p.disconnect(mappedId);
        probe = new Clutter.Text({font_description: slots[0].cells[0].get_theme_node().get_font()});
        const all = emojiGroups().flatMap(g => g.list);
        let i = 0;
        warmId = GLib.idle_add(GLib.PRIORITY_LOW, () => {
            const end = GLib.get_monotonic_time() + 3000;
            while (i < all.length && GLib.get_monotonic_time() < end) {
                probe.text = all[i++].char;
                probe.get_preferred_width(-1);
            }
            if (i < all.length) return GLib.SOURCE_CONTINUE;
            warmId = 0;
            probe.destroy();
            probe = null;
            return GLib.SOURCE_REMOVE;
        });
    });
    p.connect('destroy', () => {
        if (warmId) GLib.source_remove(warmId);
        probe?.destroy();
    });
    p.hooks = {entry, refresh};
    return p;
}
