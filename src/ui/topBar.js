import * as Main from 'resource:///org/gnome/shell/ui/main.js';

/**
 * GNOME's own top bar. The island sits where the clock was: GNOME's clock button stays in the middle, out of sight and
 * out of reach; its notifications and calendar open in the island's calendar card (ui/calendarCard.js). Any top-bar menu opening tells
 * the pill (an open panel steps aside).
 */
export class TopBar {
    /** @param {{disposer, onMenuOpen: () => void}} o onMenuOpen runs when any top-bar menu (quick settings, indicators...) opens */
    constructor({disposer, onMenuOpen}) {
        this._d = disposer;
        this._hideClock();
        for (const item of Object.values(Main.panel.statusArea))
            if (item.menu) this._d.connect(item.menu, 'open-state-changed', (_m, open) => { if (open) onMenuOpen(); });
    }

    /** GNOME's clock button: hidden in place (the island shows the time); its content opens in the island's calendar card. */
    _hideClock() {
        const dm = Main.panel.statusArea.dateMenu;
        if (!dm) return;
        dm.container.opacity = 0;
        dm.reactive = false;
        dm.menu.box.add_style_class_name('guava-datemenu');
        this._d.add(() => {
            dm.container.opacity = 255;
            dm.reactive = true;
            dm.menu.box.remove_style_class_name('guava-datemenu');
        });
    }
}
