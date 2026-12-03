import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {settleTime, springParams} from '../model/spring.js';
import {Track} from '../model/track.js';

/**
 * Named springs run on one Clutter.Timeline bound to an actor, so they follow that monitor's frame clock.
 * `to()` retargets from the current value and velocity; `tween()` runs a fixed-duration curve (the fold's ease-in) and
 * `chain: true` queues a segment after the one running instead of replacing it. `apply` may only set transforms, opacity, clips or
 * shader uniforms. Reduced motion (GNOME 51 `reducedMotion`, else `enable-animations`) jumps to the target;
 * `slow-down-factor` stretches every spring.
 */
export class Springs {
    /**
     * @param {Clutter.Actor} actor whose frame clock drives the springs
     * @param {Object<string, number>} initial name -> starting value
     * @param {(values: Object<string, number>) => void} apply called once per frame
     */
    constructor(actor, initial, apply) {
        this._apply = apply;
        this.onIdle = null; // called once when the last spring settles and the frame clock stops
        this._s = new Map(Object.entries(initial).map(([k, x]) => [k, new Track(x)]));
        this.values = {...initial};
        this._timeline = new Clutter.Timeline({actor, duration: 1000, repeat_count: -1});
        // Timed by the frame clock (the timeline's elapsed time): reading the wall clock in the callback adds scheduling jitter
        this._t0 = 0;
        this._frameId = this._timeline.connect('new-frame', () => this._tick());
        // The actor torn down from C (the Shell shutting down) before our destroy(): no frame may reach the dead actors
        this._actor = actor;
        this._destroyId = actor.connect('destroy', () => { this._destroyId = 0; this.destroy(); });
    }

    /**
     * @param {Object<string, number>} targets
     * @param {{duration:number, bounce?:number, delay?:number, chain?:boolean}} spec seconds; `chain` queues the move to start
     * at `delay` after now without dropping the segment that runs now (it takes over from wherever that one is)
     */
    to(targets, spec) {
        const settings = St.Settings.get();
        if (Springs.reduced(settings)) return this._jump(targets);
        const slow = settings.slow_down_factor;
        const p = springParams(spec, slow);
        return this._start(targets, spec, {p, dur: settleTime(p)}, slow);
    }

    /** A fixed-duration curve instead of a spring. @param {{duration:number, curve:(t:number)=>number, delay?:number, chain?:boolean}} spec */
    tween(targets, spec) {
        const settings = St.Settings.get();
        if (Springs.reduced(settings)) return this._jump(targets);
        return this._start(targets, spec, {curve: spec.curve, dur: spec.duration * settings.slow_down_factor}, settings.slow_down_factor);
    }

    _jump(targets) {
        if (!this._timeline) return; // destroyed: nothing may be applied to its actors
        for (const [k, t] of Object.entries(targets)) this._get(k).jump(t);
        this._emit(this._now());
    }

    _start(targets, spec, kind, slow) {
        if (!this._timeline) return;
        const now = this._now();
        const start = now + (spec.delay ?? 0) * slow;
        for (const [k, target] of Object.entries(targets)) this._get(k).start(kind, target, start, now, spec.chain);
        this._play(now);
    }

    /**
     * Throw a value from where it is with `velocity` (units per second) and let it spring back to its target.
     */
    kick(k, velocity, spec) {
        const settings = St.Settings.get();
        if (Springs.reduced(settings)) return;
        const p = springParams(spec, settings.slow_down_factor);
        const t = this._get(k), now = this._now();
        t.commit(now);
        t.v = velocity;
        t.start({p, dur: settleTime(p)}, t.target, now);
        this._play(now);
    }

    set(values) {
        for (const [k, x] of Object.entries(values)) this._get(k).jump(x);
        this._emit(this._now());
    }

    target(k) { return this._get(k).target; }

    get playing() { return Boolean(this._timeline?.is_playing()); }

    get busy() { return [...this._s.values()].some(s => s.busy); }

    /** @param {St.Settings} settings */
    static reduced(settings) {
        const rm = St.ReducedMotion;
        if (rm && 'reducedMotion' in settings) return settings.reducedMotion === rm.REDUCE;
        return !settings.enable_animations;
    }

    _get(k) {
        let s = this._s.get(k);
        if (!s) { s = new Track(); this._s.set(k, s); }
        return s;
    }

    /** The time of the frame being drawn while the springs run; the wall clock while they rest. */
    _now() {
        const tl = this._timeline;
        if (!tl?.is_playing()) return GLib.get_monotonic_time() / 1e6;
        return this._t0 + (tl.get_current_repeat() * tl.get_duration() + tl.get_elapsed_time()) / 1000;
    }

    _play(now) {
        if (!this._timeline || this._timeline.is_playing()) return;
        this._t0 = now;
        this._timeline.start();
    }

    _emit(now) {
        for (const [k, s] of this._s) this.values[k] = s.commit(now);
        this._apply(this.values);
    }

    _tick() {
        this._emit(this._now());
        if (!this.busy) {
            this._timeline?.stop();
            this.onIdle?.();
        }
    }

    destroy() {
        if (!this._timeline) return;
        this._timeline.stop();
        this._timeline.disconnect(this._frameId);
        this._timeline = null;
        if (this._destroyId) this._actor.disconnect(this._destroyId);
        this._destroyId = 0;
        this._actor = null;
    }
}
