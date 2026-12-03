import {springAt} from './spring.js';

/**
 * One animated value as a list of segments: a spring ({p, ...}, closed form) or a fixed-duration curve ({curve, ...}). A new
 * segment replaces the running one from its current value and velocity; with `chain` it queues and takes over at its own start.
 */
export class Track {
    constructor(x = 0) {
        this.x = x;
        this.v = 0;
        this.seg = null;
        this.queue = [];
    }

    /** Where the value is heading (the last queued segment's target). */
    get target() {
        return this.queue.length ? this.queue.at(-1).target : this.seg ? this.seg.target : this.x;
    }

    get busy() { return Boolean(this.seg) || this.queue.length > 0; }

    jump(x) {
        this.x = x;
        this.v = 0;
        this.seg = null;
        this.queue = [];
    }

    /**
     * @param {{p?:object, curve?:(t:number)=>number, dur:number}} kind @param {number} target @param {number} start
     * @param {number} [now] the clock now, to take the running value from (default: `start`)
     */
    start(kind, target, start, now = start, chain = false) {
        const seg = {...kind, x0: 0, v0: 0, target, start, end: start + kind.dur};
        if (chain && this.seg) {
            this.queue.push(seg);
            return;
        }
        const {x, v} = this.sample(now);
        Object.assign(seg, {x0: x, v0: v});
        this.seg = seg;
        this.queue = [];
    }

    /** Value and velocity at `now` (a queued segment that has started takes over first). */
    sample(now) {
        while (this.queue.length && now >= this.queue[0].start) {
            const q = this.queue.shift();
            const at = this._at(this.seg, q.start);
            Object.assign(q, {x0: at.x, v0: at.v});
            this.seg = q;
        }
        return this._at(this.seg, now);
    }

    /** Read the value at `now` into x / v and drop a finished segment. */
    commit(now) {
        const {x, v} = this.sample(now);
        this.x = x;
        this.v = v;
        if (this.seg && now >= this.seg.end && !this.queue.length) this.seg = null;
        return x;
    }

    _at(g, now) {
        if (!g) return {x: this.x, v: this.v};
        if (now >= g.end) return {x: g.target, v: 0};
        if (g.curve) return {x: g.x0 + (g.target - g.x0) * g.curve(Math.max(0, (now - g.start) / g.dur)), v: 0};
        return springAt(g.p, g.x0, g.v0, g.target, now - g.start);
    }
}
