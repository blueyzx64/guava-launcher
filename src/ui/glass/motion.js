import Clutter from 'gi://Clutter';
import St from 'gi://St';

import {PILL} from '../../model/pillTokens.js';
import {Springs} from '../springs.js';
import {setGel} from './glassView.js';

/** How glass moves: it arrives by bending in rather than only fading, and gives under a press. */

const arriving = new WeakMap(); // actor -> its running Springs

/**
 * A glass surface arrives: it swells from 92 % on a springy curve while its rim, bent hard at first, relaxes. `glass` is the
 * dressed widget when that is not the one to scale.
 */
export function materialize(actor, [px, py] = [0.5, 0.5], glass = actor) {
    if (!actor) return;
    settle(actor);
    const [ox, oy] = actor.get_pivot_point();
    actor.set_pivot_point(px, py);
    const springs = new Springs(actor, {m: 0}, ({m}) => {
        const s = 0.92 + 0.08 * m;
        actor.set_scale(s, s);
        setGel(glass, 1 + 1.4 * Math.max(0, 1 - m));
    });
    const done = () => {
        if (!arriving.delete(actor)) return;
        springs.destroy();
        actor.set_scale(1, 1);
        actor.set_pivot_point(ox, oy);
        setGel(glass, 1);
    };
    arriving.set(actor, done);
    springs.onIdle = done;
    springs.set({});
    springs.to({m: 1}, PILL.spring.materialize);
}

/** Ends an arrival where it was going. */
export function settle(actor) { arriving.get(actor)?.(); }

const MAX_FLEX = 420; // px: wider than this is a surface, not a button

/**
 * Buttons under `root` give under a press and spring back past their size. Watched from the surface itself (a menu's grab keeps
 * events from the stage), which has to be reactive for events to pass through it. Returns what undoes it.
 */
export function flexOn(root) {
    const reactive = root.reactive;
    root.reactive = true;
    const id = root.connect('captured-event', (_root, event) => {
        const type = event.type();
        if (type === Clutter.EventType.BUTTON_PRESS || type === Clutter.EventType.TOUCH_BEGIN) flex(root, global.stage.get_event_actor(event));
        return Clutter.EVENT_PROPAGATE;
    });
    return () => {
        root.disconnect(id);
        root.reactive = reactive;
    };
}

function flex(root, actor) {
    while (actor && actor !== root && !(actor instanceof St.Button)) actor = actor.get_parent();
    if (!(actor instanceof St.Button) || actor.width > MAX_FLEX || actor.name?.startsWith('guava-pill-') || actor._guavaFlex) return;
    if (!St.Settings.get().enable_animations) return;
    const button = actor, [ox, oy] = button.get_pivot_point(), [sx, sy] = button.get_scale();
    button.set_pivot_point(0.5, 0.5);
    button.ease({scale_x: sx * 0.94, scale_y: sy * 0.94, duration: 110, mode: Clutter.AnimationMode.EASE_OUT_QUAD});
    button._guavaFlex = button.connect('notify::pressed', () => {
        if (button.pressed) return;
        button.disconnect(button._guavaFlex);
        button._guavaFlex = 0;
        button.ease({scale_x: sx, scale_y: sy, duration: 360, mode: Clutter.AnimationMode.EASE_OUT_BACK,
            onStopped: () => button.set_pivot_point(ox, oy)});
    });
}
