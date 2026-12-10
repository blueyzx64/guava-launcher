import Clutter from 'gi://Clutter';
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
    const cell = ({char, name}) => {
        const b = new St.Button({style_class: 'gl-emoji', label: char, can_focus: true, accessible_name: name, width: EMOJI.cell, height: EMOJI.cell});
        b.connect('clicked', () => copy(char));
        return b;
    };

    // A view is section titles and rows of emoji; rows are made as they come into sight, so "All" costs no more than one group
    let rows = [], next = 0, shown = [];
    const addRows = count => {
        for (const end = Math.min(rows.length, next + count); next < end; next++) {
            const row = rows[next];
            if (typeof row === 'string') {
                const title = text(row, {size: 11, weight: 600, color: MUTED, extra: 'padding: 0 4px;'});
                title.set_height(EMOJI.title);
                grid.add_child(title);
                continue;
            }
            const box = new St.BoxLayout();
            for (const e of row) box.add_child(cell(e));
            grid.add_child(box);
        }
    };
    const fill = (sections, empty) => {
        shown = sections.flatMap(s => s.list);
        rows = emojiRows(sections);
        next = 0;
        grid.destroy_all_children();
        scroll.vadjustment.value = 0;
        if (!rows.length) grid.add_child(text(empty, {size: 13, color: MUTED, extra: 'padding: 12px 4px;'}));
        addRows(EMOJI.rows + 3);
    };
    scroll.vadjustment.connect('notify::value', a => {
        if (a.value + a.page_size > a.upper - 2 * EMOJI.cell) addRows(EMOJI.rows);
    });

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
    p.hooks = {entry, refresh};
    return p;
}
