import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {addRecent, EMOJI, emojiGroups, searchEmoji} from '../model/emoji.js';
import {panelSize} from '../model/panelSize.js';
import {cardHead, hbox, MUTED, text, vbox} from './widgets.js';

const BATCH = 3 * EMOJI.cols;

/** The Emoji card: a search field, a tab per group (recently used first) and a grid. A click copies the emoji. */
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
    const scroll = new St.ScrollView({style_class: 'gl-scroll', x_expand: true, height: EMOJI.rows * EMOJI.cell,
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

    // Rows are made a few at a time, so a large group never holds up a frame
    let more = 0;
    const stop = () => { if (more) GLib.Source.remove(more); more = 0; };
    let shown = [];
    const fill = (list, empty) => {
        stop();
        shown = list;
        grid.destroy_all_children();
        scroll.vadjustment.value = 0;
        if (!list.length) grid.add_child(text(empty, {size: 13, color: MUTED, extra: 'padding: 12px 4px;'}));
        let next = 0;
        const add = () => {
            for (const end = Math.min(list.length, next + BATCH); next < end; next += EMOJI.cols) {
                const row = new St.BoxLayout();
                for (const e of list.slice(next, next + EMOJI.cols)) row.add_child(cell(e));
                grid.add_child(row);
            }
            if (next < list.length) return GLib.SOURCE_CONTINUE;
            more = 0;
            return GLib.SOURCE_REMOVE;
        };
        // The rows in sight at once, the rest while idle
        if (add() && add()) more = GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, add);
    };

    const groups = [{tab: '🕘', title: 'Recently used', list: recent().map(char => ({char, name: char}))}, ...emojiGroups()];
    const buttons = groups.map((g, i) => {
        const b = new St.Button({style_class: 'gl-emoji-tab', label: g.tab, can_focus: true, accessible_name: g.title, x_expand: true, height: 32});
        b.connect('clicked', () => { entry.set_text(''); select(i); });
        tabs.add_child(b);
        return b;
    });
    const select = i => {
        buttons.forEach((b, j) => (i === j ? b.add_style_pseudo_class('checked') : b.remove_style_pseudo_class('checked')));
        fill(groups[i].list, 'Nothing used yet');
    };
    const first = recent().length ? 0 : 1;
    select(first);

    entry.clutter_text.connect('text-changed', () => {
        const q = entry.get_text();
        if (!q.trim()) { select(first); return; }
        buttons.forEach(b => b.remove_style_pseudo_class('checked'));
        fill(searchEmoji(q), 'No emoji by that name');
    });
    // Enter takes the first one
    entry.clutter_text.connect('key-press-event', (_a, ev) => {
        const key = ev.get_key_symbol();
        if ((key !== Clutter.KEY_Return && key !== Clutter.KEY_KP_Enter) || !shown.length) return Clutter.EVENT_PROPAGATE;
        copy(shown[0].char);
        return Clutter.EVENT_STOP;
    });
    p.connect('destroy', stop);
    p.hooks = {entry};
    return p;
}
