import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';

import {inkMode} from '../model/ink.js';
import {setGlass} from './glass/glassView.js';
import {sourceOf, uninstallCommand} from '../model/uninstall.js';

/**
 * A right click (or a long press) on an app in the island opens GNOME's own app menu, as on its app grid: the open windows, New
 * Window, the app's actions, Pin, Copy Uninstall Command, App Details, Quit. Choosing one closes the island. Built on the first right
 * click only.
 * @param {Clutter.Actor} actor the app's button  @param {string} appId  @param {{collapse: () => void, toast?: (t: string) => void}} island
 */
export function addAppMenu(actor, appId, island) {
    let menu = null, manager = null;
    const open = () => {
        const app = Shell.AppSystem.get_default().lookup_app(appId);
        if (!app) return;
        if (!menu) {
            manager = new PopupMenu.PopupMenuManager(actor);
            menu = new AppMenu(actor, St.Side.TOP, {favoritesSection: true, showSingleWindows: true});
            menu.setApp(app);
            menu.connect('activate', () => island.collapse());
            addUninstallItem(menu, app, island);
            Main.uiGroup.add_child(menu.actor);
            manager.addMenu(menu);
        }
        // The menu's own box turns to glass; its pointer's fill is cleared with it
        setGlass(menu.box, inkMode());
        menu.open(BoxPointer.PopupAnimation.FULL);
    };
    const right = new Clutter.ClickGesture({required_button: Clutter.BUTTON_SECONDARY, recognize_on_press: true});
    right.connect('recognize', open);
    actor.add_action(right);
    const long = new Clutter.LongPressGesture();
    long.connect('recognize', open);
    actor.add_action(long);
    actor.connect('popup-menu', () => { open(); return true; });
    actor.connect('destroy', () => { menu?.destroy(); menu = null; manager = null; });
}

/** What the app's .desktop file says about where it came from. */
function desktopFacts(app) {
    const info = app.get_app_info();
    if (!info) return null;
    const get = k => info.get_string(k) ?? null;
    return {file: info.get_filename() ?? '', flatpak: get('X-Flatpak'), exec: get('Exec'), tryExec: get('TryExec'), appImageId: get('X-AppImage-Identifier')};
}

/** The package owning `file` (rpm -qf), or null. */
function rpmOwner(file, cb) {
    let proc;
    try {
        proc = Gio.Subprocess.new(['rpm', '-qf', '--qf', '%{NAME}\\n', file], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
    } catch {
        cb(null);
        return;
    }
    proc.communicate_utf8_async(null, null, (p, res) => {
        try {
            const [, out] = p.communicate_utf8_finish(res);
            const name = p.get_successful() ? out.split('\n')[0].trim() : '';
            cb(name || null);
        } catch {
            cb(null);
        }
    });
}

/**
 * Copy Uninstall Command: the command that removes this app (dnf or rpm-ostree, flatpak, or deleting the AppImage) goes to the
 * clipboard, to paste in a terminal. Shown only for apps that came from one of those.
 */
function addUninstallItem(menu, app, island) {
    const facts = desktopFacts(app);
    if (!facts || !sourceOf(facts)) return;
    const item = new PopupMenu.PopupMenuItem('Copy Uninstall Command');
    // The setting is read each time the menu opens (the menu itself lives as long as the island's page)
    menu.connect('open-state-changed', (_m, open) => { if (open) item.visible = island.flag?.('uninstall-command') ?? true; });
    item.connect('activate', () => {
        const copy = cmd => {
            if (!cmd) { island.toast?.('No package found for this app'); return; }
            St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, cmd);
            island.toast?.('Uninstall command copied');
        };
        if (sourceOf(facts) !== 'rpm') { copy(uninstallCommand(facts)); return; }
        const ostree = GLib.file_test('/run/ostree-booted', GLib.FileTest.EXISTS);
        rpmOwner(facts.file, rpmName => copy(uninstallCommand({...facts, rpmName, ostree})));
    });
    // Beside App Details, above Quit
    const items = menu._getMenuItems();
    const at = menu._detailsItem ? items.indexOf(menu._detailsItem) : -1;
    menu.addMenuItem(item, at >= 0 ? at : undefined);
}
