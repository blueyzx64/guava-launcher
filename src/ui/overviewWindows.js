import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Workspace from 'resource:///org/gnome/shell/ui/workspace.js';

/** Minimised windows stay out of the overview's workspaces: they are in the island (GNOME's workspace thumbnails already leave them out). */
export class OverviewWindows {
    constructor({disposer}) {
        const proto = Workspace.Workspace?.prototype;
        if (typeof proto?._isOverviewWindow !== 'function') {
            console.warn('guava-launcher: the overview\'s window filter was not found; minimised windows show there');
            return;
        }
        const inj = new InjectionManager();
        inj.overrideMethod(proto, '_isOverviewWindow', orig => function (window) {
            return orig.call(this, window) && !window.minimized;
        });
        disposer.add(() => inj.clear());
    }
}
