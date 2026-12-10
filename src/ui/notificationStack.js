import Clutter from 'gi://Clutter';

import {InjectionManager} from 'resource:///org/gnome/shell/extensions/extension.js';
import {NotificationMessageGroup} from 'resource:///org/gnome/shell/ui/messageList.js';

const IN_STACK = ['second-in-stack', 'lower-in-stack'];

/**
 * A collapsed notification group shows only its newest message's text: the messages stacked under it keep their card's edge, but
 * their text (which showed through the see-through top card) fades out, and back in once the group has mostly spread open.
 */
export function hideStackedText({disposer}) {
    const hidden = new Set(), watched = new WeakSet();
    const inj = new InjectionManager();
    inj.overrideMethod(NotificationMessageGroup.prototype, '_updateStackedMessagesFade', orig => function () {
        orig.call(this);
        for (const item of this.get_children()) {
            const msg = item.child;
            if (!msg) continue;
            const hide = IN_STACK.some(c => msg.has_style_pseudo_class(c));
            if (hide === hidden.has(msg)) continue;
            if (hide) {
                hidden.add(msg);
                if (!watched.has(msg)) msg.connectObject('destroy', () => hidden.delete(msg), inj);
                watched.add(msg);
            } else {
                hidden.delete(msg);
            }
            for (const part of msg.get_children()) {
                part.ease({opacity: hide ? 0 : 255, duration: hide ? 100 : 150, delay: hide ? 0 : 100,
                    mode: hide ? Clutter.AnimationMode.EASE_OUT_QUAD : Clutter.AnimationMode.EASE_IN_QUAD});
            }
        }
    });
    disposer.add(() => {
        inj.clear();
        for (const msg of hidden) {
            msg.disconnectObject(inj);
            for (const part of msg.get_children()) {
                part.remove_all_transitions();
                part.opacity = 255;
            }
        }
        hidden.clear();
    });
}
