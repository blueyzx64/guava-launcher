import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

// The keys the page offers; Reset all puts these back (internal keys, such as what Guava lent from GNOME, are left alone)
const KEYS = ['search-shortcut', 'overview-shortcut', 'paste-shortcut', 'desktop-shortcut', 'ocr-shortcut', 'super-opens-search',
    'drag-to-tile', 'uninstall-command', 'new-window-size', 'attention-brings-window', 'island-motion', 'throw-to-tile',
    'pointer-to-new-window', 'maximized-workspace', 'window-controls', 'window-controls-side', 'top-bar-autohide', 'bar-overflow',
    'bar-tools', 'battery-countdown', 'liquid-glass', 'glass-transparency', 'glass-refraction', 'screen-ruler', 'shake-to-find', 'caps-badge'];

const TOOLS = [['picker', 'Colour picker', 'color-select-symbolic'], ['ruler', 'Screen ruler (experimental)', 'guava-ruler-symbolic'],
    ['ocr', 'Text capture', 'guava-text-capture-symbolic'], ['clipboard', 'Clipboard', 'edit-paste-symbolic'],
    ['desktop', 'Show desktop', 'user-desktop-symbolic'], ['screenshot', 'Screenshot', 'camera-photo-symbolic']];

export default class GuavaPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        this._settings = settings;
        Gtk.IconTheme.get_for_display(Gdk.Display.get_default()).add_search_path(`${this.path}/ui/icons`);
        window.set_default_size(720, 760);
        window.search_enabled = true;

        window.add(this._islandPage());
        window.add(this._windowsPage());
        window.add(this._barPage());
        window.add(this._inputPage());
        window.add(this._aboutPage(window));
    }

    _page(title, iconName) { return new Adw.PreferencesPage({title, icon_name: iconName}); }

    _group(page, title, description = '') {
        const g = new Adw.PreferencesGroup({title, description});
        page.add(g);
        return g;
    }

    _toggle(g, key, title, subtitle = '', iconName = '') {
        const row = new Adw.SwitchRow({title, subtitle});
        if (iconName) row.add_prefix(new Gtk.Image({icon_name: iconName}));
        this._settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
        g.add(row);
        return row;
    }

    /** A percentage, 0..100, as a slider with its value beside it. */
    _slider(g, key, title, subtitle = '') {
        const row = new Adw.ActionRow({title, subtitle});
        const scale = new Gtk.Scale({adjustment: new Gtk.Adjustment({lower: 0, upper: 100, step_increment: 5, page_increment: 10}),
            digits: 0, draw_value: true, value_pos: Gtk.PositionType.LEFT, hexpand: true, width_request: 220, valign: Gtk.Align.CENTER});
        scale.add_mark(50, Gtk.PositionType.BOTTOM, null); // as designed
        this._settings.bind(key, scale.adjustment, 'value', Gio.SettingsBindFlags.DEFAULT);
        row.add_suffix(scale);
        g.add(row);
        return row;
    }

    _choice(g, key, title, subtitle, options) {
        const s = this._settings;
        const row = new Adw.ComboRow({title, subtitle, model: Gtk.StringList.new(options.map(o => o[1]))});
        const sync = () => { const i = options.findIndex(o => o[0] === s.get_string(key)); if (i >= 0 && row.selected !== i) row.selected = i; };
        sync();
        row.connect('notify::selected', () => s.set_string(key, options[row.selected][0]));
        const id = s.connect(`changed::${key}`, sync);
        row.connect('destroy', () => s.disconnect(id));
        g.add(row);
        return row;
    }

    /** A shortcut: shown as keys; a click records a new one, the buttons turn it off or put the default back. */
    _shortcut(g, key, title, subtitle = '') {
        const s = this._settings;
        const row = new Adw.ActionRow({title, subtitle, activatable: true});
        const keys = new Gtk.ShortcutLabel({disabled_text: 'Off', valign: Gtk.Align.CENTER});
        const clear = new Gtk.Button({icon_name: 'edit-clear-symbolic', valign: Gtk.Align.CENTER, tooltip_text: 'Turn off', css_classes: ['flat']});
        const reset = new Gtk.Button({icon_name: 'edit-undo-symbolic', valign: Gtk.Align.CENTER, tooltip_text: 'Default', css_classes: ['flat']});
        row.add_suffix(keys);
        row.add_suffix(clear);
        row.add_suffix(reset);
        const sync = () => {
            keys.accelerator = s.get_strv(key)[0] ?? '';
            clear.sensitive = s.get_strv(key).length > 0;
            reset.sensitive = s.get_user_value(key) !== null;
        };
        sync();
        clear.connect('clicked', () => s.set_strv(key, []));
        reset.connect('clicked', () => s.reset(key));
        row.connect('activated', () => this._record(row, title, accel => s.set_strv(key, [accel])));
        const id = s.connect(`changed::${key}`, sync);
        row.connect('destroy', () => s.disconnect(id));
        g.add(row);
        return row;
    }

    /** A small dialog that takes the next key combination (Escape cancels, Backspace turns the shortcut off). */
    _record(parent, title, done) {
        const page = new Adw.StatusPage({icon_name: 'input-keyboard-symbolic', title: 'Press the new shortcut',
            description: `For “${title}”. Escape cancels, Backspace turns it off.`});
        const dialog = new Adw.Dialog({title, content_width: 420, child: page});
        const ctl = new Gtk.EventControllerKey();
        ctl.connect('key-pressed', (_c, keyval, keycode, state) => {
            const mask = state & Gtk.accelerator_get_default_mod_mask() & ~Gdk.ModifierType.LOCK_MASK;
            if (!mask && keyval === Gdk.KEY_Escape) { dialog.close(); return Gdk.EVENT_STOP; }
            if (!mask && keyval === Gdk.KEY_BackSpace) { done(null); dialog.close(); return Gdk.EVENT_STOP; }
            // a modifier alone is the start of a combination
            if ([Gdk.KEY_Shift_L, Gdk.KEY_Shift_R, Gdk.KEY_Control_L, Gdk.KEY_Control_R, Gdk.KEY_Alt_L, Gdk.KEY_Alt_R, Gdk.KEY_Super_L,
                Gdk.KEY_Super_R, Gdk.KEY_Meta_L, Gdk.KEY_Meta_R, Gdk.KEY_ISO_Level3_Shift].includes(keyval)) return Gdk.EVENT_STOP;
            if (!Gtk.accelerator_valid(keyval, mask)) { page.description = 'That key needs a modifier (Super, Ctrl, Alt or Shift).'; return Gdk.EVENT_STOP; }
            done(Gtk.accelerator_name_with_keycode(null, keyval, keycode, mask));
            dialog.close();
            return Gdk.EVENT_STOP;
        });
        dialog.add_controller(ctl);
        dialog.present(parent);
    }

    _islandPage() {
        const page = this._page('Island', 'system-search-symbolic');

        const head = new Adw.PreferencesGroup();
        const box = new Gtk.Box({orientation: Gtk.Orientation.VERTICAL, spacing: 6, halign: Gtk.Align.CENTER, margin_bottom: 6});
        box.append(new Gtk.Image({icon_name: 'guava-launcher', pixel_size: 96}));
        box.append(new Gtk.Label({label: this.metadata.name, css_classes: ['title-1']}));
        box.append(new Gtk.Label({label: `Version ${this.metadata['version-name'] ?? this.metadata.version ?? ''}`, css_classes: ['dim-label']}));
        box.append(new Gtk.Label({label: 'Search, apps, cards and live events grow out of the island in the top bar.', wrap: true,
            justify: Gtk.Justification.CENTER, max_width_chars: 52}));
        head.add(box);
        page.add(head);

        const search = this._group(page, 'Search', 'The island holds search and All apps, on the desktop and over the overview');
        this._toggle(search, 'super-opens-search', 'Super opens search', 'A lone Super press: search, then All apps, then closed');
        this._toggle(search, 'drag-to-tile', 'Drag an app to tile it', 'Drop an app from search on either half of the screen to tile it, or in the middle for a new workspace');
        this._toggle(search, 'uninstall-command', 'Copy Uninstall Command', 'In the right-click menu of apps: a command to paste in a terminal (dnf, Flatpak, AppImage)');

        const keys = this._group(page, 'Shortcuts', 'Click a shortcut to record a new one');
        this._shortcut(keys, 'search-shortcut', 'Search', 'Steps through search and All apps, like Super');
        this._shortcut(keys, 'overview-shortcut', 'Overview', 'Opens or closes the overview');
        this._shortcut(keys, 'paste-shortcut', 'Paste as', 'Paste the clipboard as plain text, a table or a link');
        this._shortcut(keys, 'desktop-shortcut', 'Show desktop', 'Windows go into the island; again brings them back');
        this._shortcut(keys, 'ocr-shortcut', 'Text capture', 'Select part of the screen to copy its text');
        return page;
    }

    _windowsPage() {
        const page = this._page('Windows', 'focus-windows-symbolic');
        const open = this._group(page, 'New windows', 'New windows open in the middle of the screen');
        this._choice(open, 'new-window-size', 'Size',
            'Square: 70 % of the screen height. Fill: the top bar hides over it when set to. Fixed-size windows keep theirs',
            [['app', "App's own size"], ['square', 'Square'], ['fill', 'Fill the screen']]);
        this._toggle(open, 'attention-brings-window', 'Windows asking for attention come to you',
            'A folder opened in the background comes to your workspace and screen; off, its workspace is shown instead');
        const motion = this._group(page, 'Motion');
        this._choice(motion, 'island-motion', 'Show desktop', 'Minimised windows always go into the island and come back out by the magic lamp',
            [['lamp', 'Magic lamp'], ['flight', 'Fly into the hidden-windows card']]);
        this._toggle(motion, 'pointer-to-new-window', 'Pointer follows new windows', 'As a window opens, the pointer glides to its middle');
        this._toggle(motion, 'throw-to-tile', 'Throw to tile', 'Throw a window left or right and it snaps to that half of the screen');
        this._toggle(motion, 'maximized-workspace', 'Maximised windows get their own workspace', 'Fullscreen windows always do');

        const ctl = this._group(page, 'Window controls', 'Close, minimise and maximise for the focused window, in the top bar');
        this._choice(ctl, 'window-controls', 'Show in the top bar', 'Fullscreen and maximised windows lose their own buttons while they show',
            [['always', 'Always'], ['maximized', 'Maximised windows only'], ['never', 'Never']]);
        this._choice(ctl, 'window-controls-side', 'Side', "The windows' own buttons move to the same side",
            [['right', 'Right'], ['left', 'Left']]);
        return page;
    }

    _barPage() {
        const s = this._settings;
        const page = this._page('Top bar', 'go-top-symbolic');
        const bar = this._group(page, 'Behaviour');
        this._toggle(bar, 'top-bar-autohide', 'Hide when a window touches it', 'It comes back at the top edge and when the island shows something');
        this._choice(bar, 'bar-overflow', 'Items that do not fit', 'The middle of the bar stays clear for the island; an arrow shows the rest',
            [['dropdown', 'In a drawer under the arrow'], ['pages', 'Swapped in place, page by page']]);

        const tools = this._group(page, 'Tool buttons', 'Shortcuts on the right of the top bar');
        for (const [key, title, iconName] of TOOLS) {
            const row = new Adw.SwitchRow({title});
            row.add_prefix(new Gtk.Image({icon_name: iconName}));
            if (key === 'ruler') s.bind('screen-ruler', row, 'sensitive', Gio.SettingsBindFlags.GET);
            const sync = () => { const on = s.get_strv('bar-tools').includes(key); if (row.active !== on) row.active = on; };
            sync();
            row.connect('notify::active', () => {
                const list = s.get_strv('bar-tools').filter(k => k !== key);
                if (row.active) list.push(key);
                s.set_strv('bar-tools', TOOLS.map(t => t[0]).filter(k => list.includes(k)));
            });
            const id = s.connect('changed::bar-tools', sync);
            row.connect('destroy', () => s.disconnect(id));
            tools.add(row);
        }
        return page;
    }

    _inputPage() {
        const page = this._page('Pointer and keyboard', 'input-mouse-symbolic');
        const g = this._group(page, 'Helpers');
        this._toggle(g, 'shake-to-find', 'Shake to find the pointer', 'Shake the mouse side to side and the pointer grows for a moment',
            'find-location-symbolic');
        this._toggle(g, 'caps-badge', 'Caps Lock at the text cursor',
            'Green for a moment when you start typing or enter a text field, white as it turns off; the island always shows Caps Lock',
            'input-keyboard-symbolic');
        this._toggle(g, 'battery-countdown', 'Battery countdown', 'A warning with a sound for the last minute of battery, then a timer on the island',
            'battery-caution-symbolic');
        const others = new Gio.Settings({schema_id: 'org.gnome.shell'}).get_strv('enabled-extensions').some(u => /blur-my-shell|liquid-glass/.test(u));
        this._toggle(g, 'liquid-glass', 'Liquid glass', others
            ? 'Another blur or glass extension is on: Guava keeps its glass to the island and leaves the rest to it'
            : 'The island, top bar, menus, dialogs and pop-ups show what is behind them; solid with high contrast', 'weather-fog-symbolic');
        for (const [key, title, subtitle] of [['glass-transparency', 'Glass transparency', 'More shows what is behind clearly; less frosts and tints it'],
            ['glass-refraction', 'Glass refraction', 'How far the edges bend what is behind']])
            this._settings.bind('liquid-glass', this._slider(g, key, title, subtitle), 'sensitive', Gio.SettingsBindFlags.GET);
        this._toggle(g, 'screen-ruler', 'Screen ruler (experimental)', 'Measure what is on screen, from search or the top bar',
            'guava-ruler-symbolic');
        return page;
    }

    _aboutPage(window) {
        const page = this._page('About', 'help-about-symbolic');
        const url = this.metadata.url;
        const links = this._group(page, this.metadata.name);
        const link = (title, subtitle, uri) => {
            const row = new Adw.ActionRow({title, subtitle, activatable: true});
            row.add_suffix(new Gtk.Image({icon_name: 'adw-external-link-symbolic'}));
            row.connect('activated', () => Gtk.show_uri(window, uri, Gdk.CURRENT_TIME));
            links.add(row);
        };
        if (url) {
            link('Website', url, url);
            link('Report a problem', 'Issues on GitHub', `${url}/issues`);
        }
        const lic = new Adw.ActionRow({title: 'Licence', subtitle: 'GNU General Public License, version 3 or later'});
        links.add(lic);

        const reset = this._group(page, 'Reset');
        const row = new Adw.ButtonRow({title: 'Reset all settings', css_classes: ['destructive-action']});
        row.connect('activated', () => {
            const ask = new Adw.AlertDialog({heading: 'Reset all settings?', body: 'Every option and shortcut on these pages goes back to its default.'});
            ask.add_response('cancel', 'Cancel');
            ask.add_response('reset', 'Reset');
            ask.set_response_appearance('reset', Adw.ResponseAppearance.DESTRUCTIVE);
            ask.connect('response', (_d, r) => { if (r === 'reset') for (const k of KEYS) this._settings.reset(k); });
            ask.present(window);
        });
        reset.add(row);
        return page;
    }
}
