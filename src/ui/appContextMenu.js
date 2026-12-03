import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as BoxPointer from 'resource:///org/gnome/shell/ui/boxpointer.js';
import {AppMenu} from 'resource:///org/gnome/shell/ui/appMenu.js';

/**
 * A right click (or a long press) on an app in the island opens GNOME's own app menu, as on its app grid: the open windows, New
 * Window, the app's actions, Pin, App Details, Quit. Choosing one closes the island. Built on the first right click only.
 * @param {Clutter.Actor} actor the app's button  @param {string} appId  @param {{collapse: () => void}} island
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
            Main.uiGroup.add_child(menu.actor);
            manager.addMenu(menu);
        }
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
