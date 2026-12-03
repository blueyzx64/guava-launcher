import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as WorkspaceSwitcherPopup from 'resource:///org/gnome/shell/ui/workspaceSwitcherPopup.js';

/**
 * Switching workspaces (the island shows every system event): GNOME's switcher popup in the middle of the screen
 * becomes a status on the pill, "Workspace 2" with "2/4" on the right; repeated switches update it in place.
 */
export class WorkspaceSource {
    /** @param {{disposer, feed: () => object|null}} o */
    constructor({disposer, feed}) {
        const proto = WorkspaceSwitcherPopup.WorkspaceSwitcherPopup.prototype;
        if (typeof proto.display !== 'function') return;
        const inj = new InjectionManager();
        inj.overrideMethod(proto, 'display', orig => function (index) {
            const f = feed();
            if (!f) { orig.call(this, index); return; }
            const n = global.workspace_manager.get_n_workspaces();
            f.status({icon: 'desktop', tint: '#8e8e93', cat: 'Workspaces', text: `Workspace ${index + 1}`, right: `${index + 1}/${n}`});
            this.destroy();
        });
        disposer.add(() => inj.clear());
    }
}
