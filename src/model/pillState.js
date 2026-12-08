import { PILL } from './pillTokens.js';

/**
 * The pill's event rules as a pure state machine. Time comes in as `now` (ms); nothing is scheduled here. Read `snapshot().timers`
 * ({id, at} in now's clock), arm one source per entry and call `tick(now)` when one is due.
 *
 * Event: {type: 'osd'|'status'|'notice'|'shot'|'alert'|'cue'|'copy', kind?, icon?, ...}. A copy peeks like a status and a newer
 * copy replaces it in place. osd twins match by `kind`, status twins by `icon`, a cue replaces the cue before it. A cue goes
 * straight to the stack, never peeks and keeps the stack out for `ev.ms`. Copies and cues are dropped while a card is open or a
 * fullscreen app is. Every mutator returns a list of effects for the view:
 *   {type: 'peek', ev, inPlace} {type: 'rest'} {type: 'stackIn'|'stackUpdate', id}
 *   {type: 'stackOut', id, why: 'overflow'|'dismiss'|'cleared'|'waiting'} {type: 'fold', ids}
 *   {type: 'badge', missed} {type: 'caps', shown, glyph}
 */
const S = PILL.stack;
const isLevel = ev => ev.type === 'osd' || ev.type === 'alert';
const isTwin = (a, b) => a.type === b.type && (a.type === 'osd' ? a.kind === b.kind : a.type === 'cue' || a.type === 'copy' || (a.type === 'status' && a.icon === b.icon));

export class PillState {
    constructor() {
        this._slow = 1;
        this._pill = null; // {ev, t} or null at rest
        this._stack = []; // newest first: {id, ev}
        this._queue = []; // events waiting for a card to close or fullscreen to end
        this._inbox = [];
        this._missed = []; // notices that folded unseen, newest first
        this._timers = new Map(); // id -> at
        this._stackRem = S.clockMs;
        this._hover = false;
        this._cardOpen = false;
        this._fullscreen = false;
        this._arriving = false; // a window is flowing into or out of the island (arrive)
        this._sticky = false;
        this._stickyHidden = false;
        this._overview = false;
        this._urgent = false; // something that must stay in sight (the battery countdown)
        this._away = false; // the top bar slid away over a window: the resting pill goes with it, peeks still show
        this._dnd = false;
        this._caps = { on: false, shown: false };
        this._nextId = 1;
        this._fx = [];
    }

    /** Slow-down factor applied to every timer the machine arms. */
    setSlow(f) { this._slow = f; }

    fire(ev, now) {
        ev = { ...ev, t: now };
        if (ev.type === 'notice') {
            this._inbox.unshift(ev);
            if (this._inbox.length > 20) this._inbox.pop();
            if (this._dnd) { // Do Not Disturb: it went unseen, so the pill counts it (+N) and a click on the badge brings it out
                this._missed.unshift(ev);
                if (this._missed.length > 20) this._missed.pop();
                this._fx.push({ type: 'badge', missed: this._missed.length });
                return this._take();
            }
        }
        if (ev.type === 'cue') {
            // pinned over a fullscreen app the island stays in reach, so its cues still come
            if (!this._cardOpen && (!this._fullscreen || this._stickyShown() || this._stickyHidden)) {
                this._push(ev, now);
            }
        } else if (ev.type === 'copy' && this._cardOpen) {
            // dropped
        } else if (this._cardOpen) {
            if (ev.type !== 'osd') this._enqueue(ev);
        } else {
            this._route(ev, now);
        }
        return this._take();
    }

    tick(now) {
        const due = [...this._timers].filter(([, at]) => at <= now).sort((a, b) => a[1] - b[1]);
        for (const [id] of due) {
            if (!this._timers.has(id)) continue;
            this._timers.delete(id);
            if (id === 'peek') this._endPeek(now);
            else if (id === 'stack') this._fold();
            else if (id === 'drain') this._drain(now);
            else if (id === 'arrive') this._arriving = false;
            else if (id === 'caps') { this._caps.shown = false; this._fx.push({ type: 'caps', shown: false, glyph: this._glyph() }); }
        }
        return this._take();
    }

    /** Pointer over (on) or off the stack. Hover pauses the shared clock; leaving resumes it with at least 1.5 s. */
    hover(on, now) {
        if (on) {
            if (!this._stack.length || this._hover) return this._take();
            this._hover = true;
            if (this._timers.has('stack')) this._stackRem = Math.max(0, (this._timers.get('stack') - now) / this._slow);
            this._timers.delete('stack');
        } else if (this._hover) {
            this._hover = false;
            this._arm(Math.max(S.minAfterHoverMs, this._stackRem), now);
        }
        return this._take();
    }

    /**
     * Pointer on the peek (the pill or its buttons): its clock stops, so a copy alert or a screenshot never folds under the pointer
     * on its way to a button; leaving gives it at least 1.5 s more (as the stack's hover does).
     */
    peekHover(on, now) {
        if (on) {
            if (!this._pill || this._peekRem !== undefined || !this._timers.has('peek')) return this._take();
            this._peekRem = Math.max(0, (this._timers.get('peek') - now) / this._slow);
            this._timers.delete('peek');
        } else if (this._peekRem !== undefined) {
            const rem = this._peekRem;
            this._peekRem = undefined;
            if (this._pill) this._timers.set('peek', now + Math.max(S.minAfterHoverMs, rem) * this._slow);
        }
        return this._take();
    }

    /** The +N badge: missed notices come back out as a stack. Only while the pill rests and may show. */
    badgeClick(now) {
        if (!this._missed.length || this._pill || this._cardOpen || this._fullscreen) return this._take();
        const evs = this._missed.reverse(); // oldest first, newest ends on top
        this._missed = [];
        this._fx.push({ type: 'badge', missed: 0 });
        for (const ev of evs) this._push(ev, now);
        return this._take();
    }

    /** Inbox "Clear": the list empties (GNOME's own notifications are acknowledged by the caller). */
    clearInbox() {
        this._inbox = [];
        return this._take();
    }

    openInbox() {
        if (this._missed.length) { this._missed = []; this._fx.push({ type: 'badge', missed: 0 }); }
        return this._take();
    }

    /** A card (inbox, media, search...) opens or closes. Opening clears the pill and stack; alerts wait. */
    cardOpen(on, now) {
        if (on === this._cardOpen) return this._take();
        this._cardOpen = on;
        if (on) {
            if (this._pill) {
                if (this._pill.ev.type === 'alert') this._queue.unshift(this._pill.ev);
                this._pill = null;
                this._fx.push({ type: 'rest' });
            }
            for (const c of this._stack) {
                if (c.ev.type === 'alert') this._queue.push(c.ev);
                this._fx.push({ type: 'stackOut', id: c.id, why: c.ev.type === 'alert' ? 'waiting' : 'cleared' });
            }
            this._stack = [];
            this._hover = false;
            this._timers.delete('peek');
            this._timers.delete('stack');
            this._timers.delete('drain');
        } else if (this._queue.length) {
            this._timers.set('drain', now + S.drainDelayMs * this._slow);
        }
        return this._take();
    }

    /**
     * A window goes into the island or comes out of it while the island is out of sight (the bar away, a fullscreen app): the island
     * alone shows for it, `ms` long, then goes as it was.
     */
    arrive(now, ms) {
        const until = now + ms * this._slow;
        if ((this._timers.get('arrive') ?? 0) < until) this._timers.set('arrive', until);
        this._arriving = true;
        return this._take();
    }

    /**
     * The top bar is away (a window touches it): the pill stays pinned as an outline when sticky, else rests out of sight; every
     * event still peeks and stacks.
     */
    setAway(on, over = false) {
        this._barOver = over; // the hidden bar was called back over what covers it: the island comes with it, fullscreen or not
        if (on && !this._away) this._stickyHidden = false;
        this._away = on;
        return this._take();
    }

    /** Over a fullscreen app the resting pill stays as an outline (a setting). */
    setSticky(on) {
        this._sticky = on;
        return this._take();
    }

    /** The overview is open: the pill is its search field and the circles stay beside it. */
    setOverview(on) {
        this._overview = on;
        return this._take();
    }

    /** A secondary click on the outline: it goes until the next event, a window minimised or maximised, or fullscreen ends. */
    hideSticky() {
        if (this._fullscreen) this._stickyHidden = true;
        return this._take();
    }

    /** A window was minimised or maximised: the outline comes back. */
    showSticky() {
        this._stickyHidden = false;
        return this._take();
    }

    _stickyShown() { return this._sticky && !this._stickyHidden; }

    setFullscreen(on, now) {
        if (on === this._fullscreen) return this._take();
        this._fullscreen = on;
        this._stickyHidden = false;
        // Every event still shows over a fullscreen app; only the resting pill goes, unless it stays as an outline (sticky)
        if (!on && !this._cardOpen) {
            this._drain(now);
        }
        return this._take();
    }

    setDnd(on) { this._dnd = on; return this._take(); }

    /** While on, the island and its circles show over fullscreen apps and with the bar away. */
    setUrgent(on) { this._urgent = on; return this._take(); }

    /** A keyed alert changes where it is (peeking or waiting). */
    amend(key, patch) {
        if (this._pill?.ev.key === key) {
            this._pill.ev = { ...this._pill.ev, ...patch };
            this._fx.push({ type: 'peek', ev: this._pill.ev, inPlace: true });
        }
        this._queue = this._queue.map(e => (e.key === key ? { ...e, ...patch } : e));
        return this._take();
    }

    /** A keyed alert is over. */
    drop(key, now) {
        this._queue = this._queue.filter(e => e.key !== key);
        if (this._pill?.ev.key === key) this._endPeek(now);
        return this._take();
    }

    setCaps(on, now) {
        if (on === this._caps.on) return this._take();
        this._caps.on = on;
        if (on) {
            this._caps.shown = true;
            this._timers.delete('caps');
        } else {
            this._timers.set('caps', now + PILL.caps.hideDelayMs * this._slow);
        }
        this._fx.push({ type: 'caps', shown: this._caps.shown, glyph: this._glyph() });
        return this._take();
    }

    /**
     * A screenshot's cue (its buttons go on the screenshot's own card): the newest screenshot still on the pill or in the stack takes the actions. A peeking one shows them in place and peeks for `ms`; a stacked one
     * updates in place and stays `ms`. Returns {fx, found}; nothing found leaves the caller to hold the actions for the shot to come.
     */
    amendShot(actions, ms, now) {
        const fresh = ev => ev.type === 'shot' && now - ev.t < S.shotCueMs;
        if (this._pill && fresh(this._pill.ev)) {
            this._pill.ev = { ...this._pill.ev, actions, ms };
            // its time is not extended by the buttons arriving
            this._fx.push({ type: 'peek', ev: this._pill.ev, inPlace: true });
            return { fx: this._take(), found: true };
        }
        // Still waiting its turn (another peek is out, a card or the screenshot tool was up): it comes out with its cues
        const qi = this._queue.findIndex(fresh);
        if (qi >= 0) {
            this._queue[qi] = { ...this._queue[qi], actions, ms };
            return { fx: this._take(), found: true };
        }
        const c = this._stack.find(x => fresh(x.ev));
        if (!c) return { fx: this._take(), found: false };
        c.ev = { ...c.ev, actions, ms };
        this._fx.push({ type: 'stackUpdate', id: c.id });
        this._arm(Math.max(S.clockMs, ms ?? 0), now);
        return { fx: this._take(), found: true };
    }

    /** The peek was clicked away or acted on. */
    dismissPeek(now) {
        if (this._pill) this._endPeek(now);
        return this._take();
    }

    /**
     * A press somewhere else on the screen: the pill's events step aside at once, as if their time were up. A peek ends (the next waiting
     * event may come out) and the stack folds into the pill (unseen notices go to the +N badge). Alerts stay: they wait for an answer.
     */
    clickAway(now) {
        if (this._pill && this._pill.ev.type !== 'alert') this._endPeek(now);
        if (this._hasLiveStack()) { this._timers.delete('stack'); this._fold(); }
        return this._take();
    }

    dismissCard(id) {
        const i = this._stack.findIndex(c => c.id === id);
        if (i < 0) return this._take();
        this._stack.splice(i, 1);
        this._fx.push({ type: 'stackOut', id, why: 'dismiss' });
        if (!this._stack.length) this._hover = false;
        if (!this._hasLiveStack()) this._timers.delete('stack');
        return this._take();
    }

    snapshot() {
        const n = this._stack.length, hovered = this._hover;
        const stack = this._stack.map((c, i) => ({
            id: c.id, ev: c.ev,
            y: hovered ? i * (S.card.h + S.gap) : Math.min(i, S.shown - 1) * S.peek,
            scale: hovered ? 1 : 1 - S.depth * Math.min(i, S.shown),
            visible: hovered || i < S.shown,
        }));
        // Covered: a fullscreen app, or a window under the top bar (it went away); the pinned island rests there as an outline
        const covering = this._fullscreen && !this._barOver;
        const outlined = (covering || this._away) && this._stickyShown() && !this._pill && !this._stack.length && !this._cardOpen &&
            !this._overview && !this._arriving && !this._urgent;
        const hidden = (covering && !this._stickyShown() && !this._urgent) || this._cardOpen || outlined;
        const away = this._away && !this._pill && !this._stack.length && !this._cardOpen && !this._arriving && !this._stickyShown() && !this._urgent;
        return {
            pill: this._pill ? { mode: 'peek', ev: this._pill.ev } : { mode: 'rest', ev: null },
            stack,
            hovered,
            more: !hovered && n > S.shown ? n - S.shown : 0,
            missed: this._missed.length,
            // pinned as an outline, its circles stay beside it
            badge: this._missed.length > 0 && !this._pill && (!hidden || outlined) && !away,
            caps: { shown: this._caps.shown, glyph: this._glyph(), visible: this._caps.shown && (!hidden || this._overview || outlined) && !away },
            // the activity bubbles tuck in while it peeks, a card is open or a fullscreen app is; in the overview they ride beside its field
            bubbles: !this._pill && (!hidden || this._overview || outlined) && !away,
            cardOpen: this._cardOpen,
            fullscreen: this._fullscreen,
            fullscreenMinimized: this._fullscreen && this._stickyHidden && !this._pill && !this._stack.length && !this._cardOpen && !this._urgent,
            urgent: this._urgent,
            fullscreenDismissed: this._fullscreen && this._stickyHidden,
            // Gone over a fullscreen primary monitor unless something peeks, and at rest while the top bar is away. A panel, card or
            // the overview's field opened over a fullscreen app shows in full (otherwise it would be drawn invisible with its grab live)
            visible: (!covering || this._stickyShown() || Boolean(this._pill) || this._stack.length > 0 || this._cardOpen || this._overview || this._arriving || this._urgent) && !away,
            outline: outlined,
            arriving: Boolean(this._arriving),
            overview: Boolean(this._overview),
            away: this._away,
            dnd: this._dnd,
            inbox: [...this._inbox],
            waiting: this._queue.length,
            timers: [...this._timers].map(([id, at]) => ({ id, at })).sort((a, b) => a.at - b.at),
        };
    }

    _glyph() { return this._caps.on ? 'on' : 'off'; }

    _take() { const fx = this._fx; this._fx = []; return fx; }

    _enqueue(ev) {
        this._queue.push(ev);
        if (this._queue.length > S.queueMax) this._queue.shift();
    }

    /**
     * Statuses (charging, unplugged, Wi-Fi...) and screenshots only grow out of the island and go back: they never become stacked cards.
     */
    _passing(ev) { return ev?.type === 'status' || ev?.type === 'shot'; }

    _hasLiveStack() { return this._stack.some(c => c.ev.type !== 'alert'); }

    /** Where an event goes once it may be shown. */
    _route(ev, now) {
        const cur = this._pill && this._pill.ev;
        if (cur) {
            if (ev.type === 'osd' && cur.type === 'osd') return this._show(ev, now, ev.kind === cur.kind);
            if (ev.type === 'status' && cur.type === 'status' && ev.icon === cur.icon) return this._show(ev, now, true);
            if (ev.type === 'copy' && cur.type === 'copy') return this._show(ev, now, true);
            // A passing one takes the island's place from another passing one; it never goes to the stack, nor sends the shown one there
            if (this._passing(ev) && (this._passing(cur) || isLevel(cur))) return this._show(ev, now, false);
            if (isLevel(ev)) {
                this._show(ev, now, false);
                if (cur.type !== 'osd' && !this._passing(cur)) this._push(cur, now);
                return undefined;
            }
            if (this._passing(cur)) return this._show(ev, now, false);
            if (isLevel(cur)) return this._push(ev, now);
            this._pill = null;
            this._timers.delete('peek');
            this._fx.push({ type: 'rest' });
            if (this._passing(ev)) { this._push(cur, now); return this._show(ev, now, false); }
            this._push(cur, now);
            return this._push(ev, now);
        }
        if (!isLevel(ev) && !this._passing(ev) && this._hasLiveStack()) return this._push(ev, now);
        return this._show(ev, now, false);
    }

    _show(ev, now, inPlace) {
        this._pill = { ev };
        // A screenshot keeps its own time, with its buttons or not
        const dur = ev.holdMs ?? (ev.type !== 'shot' && ev.actions?.length && ev.ms ? Math.max(PILL.peekMs[ev.type], ev.ms) : PILL.peekMs[ev.type]);
        if (this._peekRem !== undefined) { this._peekRem = dur ?? 0; this._timers.delete('peek'); } else if (dur) this._timers.set('peek', now + dur * this._slow);
        else this._timers.delete('peek');
        this._fx.push({ type: 'peek', ev, inPlace });
    }

    _push(ev, now) {
        if (ev.key) return; // a keyed alert is never stacked: its activity stays beside the island
        const twin = this._stack.find(c => isTwin(c.ev, ev));
        if (twin) {
            twin.ev = ev;
            this._fx.push({ type: 'stackUpdate', id: twin.id });
        } else {
            if (this._stack.length >= S.max) {
                const i = this._stack.findLastIndex(c => c.ev.type !== 'alert');
                if (i >= 0) {
                    this._fx.push({ type: 'stackOut', id: this._stack[i].id, why: 'overflow' });
                    this._stack.splice(i, 1);
                }
            }
            const c = { id: this._nextId++, ev };
            this._stack.unshift(c);
            this._fx.push({ type: 'stackIn', id: c.id });
        }
        // a cue keeps the stack out for its own time (a drag may still be on its way); a later card never cuts that short
        const left = this._stack.some(c => c.ev.ms) && this._timers.has('stack') ? (this._timers.get('stack') - now) / this._slow : 0;
        this._arm(Math.max(S.clockMs, left, ev.ms ?? 0), now);
    }

    /** (Re)start the shared stack clock; no timer while hovered or with only pinned cards. */
    _arm(ms, now) {
        this._timers.delete('stack');
        this._stackRem = ms;
        if (this._hover || !this._hasLiveStack()) return;
        this._timers.set('stack', now + ms * this._slow);
    }

    _fold() {
        const out = this._stack.filter(c => c.ev.type !== 'alert');
        if (!out.length) return;
        this._stack = this._stack.filter(c => c.ev.type === 'alert');
        this._hover = false;
        const unseen = out.filter(c => c.ev.type === 'notice').map(c => c.ev);
        this._missed = [...unseen, ...this._missed];
        this._fx.push({ type: 'fold', ids: out.map(c => c.id) });
        if (unseen.length) this._fx.push({ type: 'badge', missed: this._missed.length });
    }

    _endPeek(now) {
        this._timers.delete('peek');
        this._pill = null;
        this._fx.push({ type: 'rest' });
        this._drain(now);
    }

    /** Waiting events come out together: one alone peeks, several stack. */
    _drain(now) {
        this._timers.delete('drain');
        if (this._cardOpen) return;
        this._queue = this._queue.filter(e => e.type !== 'osd' || now - e.t < S.osdStaleMs);
        const ready = [...this._queue];
        if (!ready.length) return;
        this._queue = this._queue.filter(e => !ready.includes(e));
        if (ready.length === 1) this._route(ready[0], now);
        else for (const ev of ready) this._push(ev, now);
    }
}
