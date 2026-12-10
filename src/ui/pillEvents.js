import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { Disposer } from '../lib/disposer.js';
import { peekSize } from '../model/pillPeeks.js';
import { PillState } from '../model/pillState.js';
import { PILL } from '../model/pillTokens.js';
import { Bubbles } from './pillBubbles.js';
import { PeekViews } from './pillPeeks.js';
import { StackLayer } from './pillStack.js';

const now = () => GLib.get_monotonic_time() / 1000;

/**
 * Drives the pill from the pure state machine: event sources call `feed`, effects become shape springs and peek content,
 * and one GLib timeout (armed from the machine's timers, none while idle) ends peeks and folds the stack.
 */
export class PillEvents {
    /** @param {import('./pillSurface.js').PillSurface} surface @param {{dnd?: boolean, services?: object, onCard?: (open: boolean) => void, onSearch?: () => void}} o services: the activities for the bubbles (none, no bubbles); onSearch: a click on the resting pill */
    constructor(surface, { dnd = false, services = null, onCard = () => { }, onSearch = () => { }, onInbox = () => { }, onMedia = () => { }, onClipboard = () => { }, onVisible = () => { } } = {}) {
        this._onVisible = onVisible;
        this._d = new Disposer({ removeSource: id => { if (GLib.MainContext.default().find_source_by_id(id)) GLib.Source.remove(id); } });
        this._surface = surface;
        this._inbox = onInbox;
        this._state = new PillState();
        this._state.setDnd(dnd);
        this._timer = 0;
        // The island is part of the top bar: hidden with it, while every event still shows (and brings the bar)
        this._state.setSticky(false);
        this._look = () => 'glass';
        this._shotCue = null;
        this._visible = true;
        this._panel = false;
        this._views = new PeekViews(surface.content, surface.cx, {
            onDismiss: () => this._run(s => s.dismissPeek(now())),
            onAct: () => { this._state.snapshot().pill.ev?.onAct?.(); this._run(s => s.dismissPeek(now())); },
            // A peek's button: the action runs, then the peek ends. A card the action opens takes the shape straight from the peek
            onCue: i => {
                const a = this._state.snapshot().pill.ev?.actions?.[i];
                try { a?.run(); } catch (e) { console.warn(`guava-launcher: cue: ${e.message}`); }
                this._run(s => s.dismissPeek(now()));
            },
        });
        this._d.add(() => this._views.destroy());
        // The pointer on the peek or its buttons holds it
        this._peekHoverIdle = 0;
        // removed after the handlers below (the disposer runs newest first), so a destroy no longer re-arms it
        this._d.add(() => { if (this._peekHoverIdle) GLib.Source.remove(this._peekHoverIdle); this._peekHoverIdle = 0; });
        const peekMoved = () => {
            if (this._peekHoverIdle) return;
            this._peekHoverIdle = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
                this._peekHoverIdle = 0;
                const on = surface.hit.has_pointer || this._views.buttons.some(b => b.has_pointer);
                this._run(s => s.peekHover(on, now()));
                return GLib.SOURCE_REMOVE;
            });
        };
        for (const a of [surface.hit, ...this._views.buttons]) this._d.connect(a, 'notify::has-pointer', peekMoved);
        this._layer = { apply: v => this._views.follow(v) };
        surface.addLayer(this._layer);
        this._stack = new StackLayer(surface.under, {
            onHover: on => this._run(s => s.hover(on, now())),
            onOpen: id => this._openCard(id),
            onDismiss: (id, dir) => this._dismissCard(id, dir),
            onAct: id => { this._cardEvent(id)?.onAct?.(); this._dismissCard(id, 0, false); },
            // A cue's button: the card goes first (the action may open a panel or start a tool)
            onCue: (id, i) => {
                const a = this._cardEvent(id)?.actions?.[i];
                this._dismissCard(id, 0, false);
                try { a?.run(); } catch (e) { console.warn(`guava-launcher: cue: ${e.message}`); }
            },
        }, {glass: surface.glass});
        this._d.add(() => this._stack.destroy());
        this._badge = 0;
        this._bubbles = services ? new Bubbles(surface, { services, onCard }) : null;
        this._d.add(() => this._bubbles?.destroy());
        this._bubbles?.syncState(this._state.snapshot());
        this._d.connect(surface.badge, 'clicked', () => this._run(s => s.badgeClick(now())));
        this._d.add(() => { if (this._timer) GLib.Source.remove(this._timer); this._timer = 0; });
        this._nudgeId = 0;
        this._d.add(() => { if (this._nudgeId) GLib.Source.remove(this._nudgeId); this._nudgeId = 0; });
        // At rest a click opens the search; notices and screenshots open what they stand for
        this._d.connect(surface.hit, 'clicked', () => {
            const ev = this._state.snapshot().pill.ev;
            if (!ev) { if (this._bubbles?.compact) onMedia(); else onSearch(); return; }
            if (ev.type === 'notice') { onInbox(); return; }
            if (ev.type === 'copy') { this._run(s => s.dismissPeek(now())); onClipboard(); return; }
            if (ev.type !== 'shot') return;
            // The peek ends first: opening posts the "Opening <app>" status, which must not be the peek that ends
            this._run(s => s.dismissPeek(now()));
            try { ev.onOpen?.(); } catch (e) { console.warn(`guava-launcher: open peek: ${e.message}`); }
        });
        // A press elsewhere while a peek or the stack is out: they step aside; the press goes on to where it was aimed
        this._d.connect(global.stage, 'captured-event', (_a, ev) => {
            const t = ev.type();
            if (t !== Clutter.EventType.BUTTON_PRESS && t !== Clutter.EventType.TOUCH_BEGIN) return Clutter.EVENT_PROPAGATE;
            // An activity card out of a circle closes on a press elsewhere too
            if (this._bubbles?.cardOpen) {
                const s0 = global.stage.get_event_actor?.(ev) ?? ev.get_source?.();
                if (!(s0 && surface.root.contains(s0)) && !(s0 && this._bubbles.owns?.(s0))) this._bubbles.closeCard();
            }
            const snap = this._state.snapshot();
            if ((snap.pill.mode === 'rest' || snap.pill.ev?.type === 'alert') && !snap.stack.some(c => c.ev.type !== 'alert')) return Clutter.EVENT_PROPAGATE;
            const src = global.stage.get_event_actor?.(ev) ?? ev.get_source?.();
            if (src && surface.root.contains(src)) return Clutter.EVENT_PROPAGATE;
            this._run(s => s.clickAway(now()));
            return Clutter.EVENT_PROPAGATE;
        });
        // A press inside an app's window never reaches the stage (Mutter sends it to the window): poll the pointer's buttons instead
        this._pressWatch = 0;
        this._d.add(() => { if (this._pressWatch) GLib.Source.remove(this._pressWatch); this._pressWatch = 0; });
        // Hidden over a fullscreen primary monitor; feature check, not a version check
        if (typeof global.display.get_monitor_in_fullscreen === 'function') {
            this._d.connect(global.display, 'in-fullscreen-changed', () => this._syncFullscreen());
            this._syncFullscreen();
            this._syncFullscreenInteractive(this._state.snapshot());
        }
        this.feed = {
            osd: ev => this._fire({ type: 'osd', ...ev }),
            status: ev => this._fire({ type: 'status', ...ev }),
            notice: ev => this._fire({ type: 'notice', ...ev }),
            alert: ev => this._fire({ type: 'alert', ...ev }),
            // A screenshot and its cue meet in one card, whichever comes first (the notification or the screenshot-taken signal)
            shot: ev => {
                const p = this._shotCue;
                this._shotCue = null;
                this._fire(p && now() - p.at < PILL.stack.shotCueMs ? { type: 'shot', ...ev, actions: p.actions, ms: p.ms } : { type: 'shot', ...ev });
            },
            cue: ev => {
                if (!ev.forShot) { this._fire({ type: 'cue', ...ev }); return; }
                const { fx, found } = this._state.amendShot(ev.actions, ev.ms, now());
                this._apply(fx);
                this._shotCue = found ? null : { actions: ev.actions, ms: ev.ms, at: now() };
            },
            copy: ev => this._fire({ type: 'copy', ...ev }),
            event: ev => this._fire(ev),
            dnd: on => this._run(s => s.setDnd(on)),
            urgent: on => this._run(s => s.setUrgent(on)),
            amend: (key, patch) => this._run(s => s.amend(key, patch)),
            drop: key => this._run(s => s.drop(key, now())),
            // A drag over the cards (ui/cues.js); a drop on a cue's button runs it
            dragOver: (x, y) => this._stack.dragOver(x, y),
            dragEnd: drop => this._stack.dragEnd(drop),
            cardOpen: on => this._run(s => s.cardOpen(on, now())),
            caps: on => this._run(s => s.setCaps(on, now())),
        };
    }

    openInbox() { this._run(s => s.openInbox(now())); }

    clearInbox() { this._run(s => s.clearInbox()); }

    /** What the machine shows now. */
    get snapshot() { return this._state.snapshot(); }

    get views() { return this._views; }

    get bubbles() { return this._bubbles; }

    get busy() {
        const snap = this._state.snapshot();
        return snap.pill.mode !== 'rest' || snap.stack.length > 0 || this._views.animating || Boolean(this._stack.springs?.playing);
    }

    /** A panel owns the pill's shape: the machine holds its events, a peek in flight leaves without touching the shape. */
    setPanel(on) {
        if (on === this._panel) return;
        this._panelOn(on);
    }

    setOverview(on) {
        this._run(s => s.setOverview(on));
        this._syncFullscreenInteractive(this._state.snapshot());
    }

    _panelOn(on) {

        this._panel = on;
        if (on) this._views.hide();
        this._run(s => s.cardOpen(on || Boolean(this._bubbles?.cardOpen), now()));
        this._syncFullscreenInteractive(this._state.snapshot());
    }

    get panelOpen() { return this._panel; }

    setFullscreen(on) { this._run(s => s.setFullscreen(on, now())); }

    /** A window flows into the island or out of it: an island out of sight shows for `ms`. */
    arrive(ms) { this._run(s => s.arrive(now(), ms)); }

    _syncFullscreen() {
        this.setFullscreen(Boolean(global.display.get_monitor_in_fullscreen(Main.layoutManager.primaryIndex)));
        this._syncFullscreenInteractive(this._state.snapshot());
    }

    _syncFullscreenInteractive(snap) {
        if (!snap.fullscreen) {
            this._surface.setHitEnabled(true);
            this._surface.setTucked(false);
            this._topbar?.setFullscreenMinimized?.(false);
            return;
        }

        const hasEvent =
            snap.pill.mode !== 'rest' ||
            snap.stack.length > 0 ||
            Boolean(this._panel) ||
            Boolean(this._bubbles?.cardOpen) ||
            Boolean(snap.caps?.shown) ||
            snap.urgent;

        const minimized = Boolean(snap.fullscreenMinimized) && !hasEvent;
        this._surface.setTucked(minimized);
        this._surface.setHitEnabled(hasEvent && !minimized);
        this._topbar?.setFullscreenMinimized?.(minimized);
    }

    /** The top bar slid away over a window: the resting island goes with it; events still show, and bring the bar. */
    setBarAway(on, over) { this._run(s => s.setAway(on, over)); }

    _fire(ev) {
        this._run(s => s.fire(ev, now()));
    }

    _run(fn) {
        this._state.setSlow(St.Settings.get().slow_down_factor);
        this._apply(fn(this._state));
    }

    _cardEvent(id) { return this._state.snapshot().stack.find(c => c.id === id)?.ev; }

    /** A click on a stacked card: a notification or screenshot opens what it stands for and leaves the stack. */
    _openCard(id) {
        const ev = this._cardEvent(id);
        if (ev?.type === 'notice') { this._dismissCard(id, 0, false); this._inbox(); return; }
        if (ev?.type !== 'shot') return;
        try { ev.onOpen?.(); } catch (e) { console.warn(`guava-launcher: open card: ${e.message}`); }
        this._dismissCard(id, 0, false);
    }

    /** The card leaves (`dir` -1/1 flings it sideways) and the notification is acknowledged. */
    _dismissCard(id, dir, acknowledge = true) {
        const ev = this._cardEvent(id);
        if (!ev) return;
        const slot = this._stack.slot(id);
        if (slot) slot.dir = dir;
        if (acknowledge) { try { ev.onDismiss?.(); } catch (e) { console.warn(`guava-launcher: dismiss card: ${e.message}`); } }
        this._run(s => s.dismissCard(id));
    }

    _apply(fx) {

        const lastPeek = fx.findLastIndex(f => f.type === 'peek');
        fx.forEach((f, i) => {
            if (f.type === 'peek') this._peek(f.ev, f.inPlace);
            else if (f.type === 'rest' && lastPeek < i) this._rest();
        });
        const snap = this._state.snapshot();
        this._stack.sync(fx, snap);
        if (fx.some(f => f.type === 'fold')) this._surface.squash(PILL.stack.fold.squashAtS);
        this._syncBadge(fx.some(f => f.type === 'fold') ? PILL.stack.fold.squashAtS : 0, snap);
        this._syncVisible();
        this._syncLook(snap);
        this._bubbles?.syncState(snap);
        this._arm();
        this._syncFullscreenInteractive(snap)
    }

    _syncLook(snap) { this._surface.setRestLook(snap.outline ? this._look() : 'glass'); }

    get tucked() {
        return Boolean(this._state.snapshot().fullscreenDismissed);
    }

    /** +N: the missed count while the pill rests, none while it peeks or a card is open. */
    _syncBadge(delay, snap) {
        const n = snap.badge ? snap.missed : 0;
        if (n === this._badge) return;
        this._badge = n;
        this._surface.setBadge(n, delay);
    }

    _peek(ev, inPlace = false) {
        if (this._panel) return;
        this._views.show(ev);
        this._surface.setShape(peekSize(ev), 'peek');
        if (ev.type === 'alert' && !inPlace) {
            if (this._nudgeId) GLib.Source.remove(this._nudgeId);
            this._nudgeId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, PILL.alertNudge.delayMs, () => { this._nudgeId = 0; this._surface.nudge(); return GLib.SOURCE_REMOVE; });
        }
    }

    _rest() {
        if (this._panel) { this._views.hide(); return; }
        // The content stays on the shape and shrinks with it into the pill
        this._views.fold(this._surface.rest);
        this._surface.setShape({ ...this._surface.rest, top: PILL.top }, PILL.spring.close);
    }

    _syncPressWatch(snap) {
        const out = snap.pill.mode !== 'rest' && snap.pill.ev?.type !== 'alert' || snap.stack.some(c => c.ev.type !== 'alert');
        if (!out) { if (this._pressWatch) GLib.Source.remove(this._pressWatch); this._pressWatch = 0; return; }
        if (this._pressWatch) return;
        const BUTTONS = Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON3_MASK;
        let was = Boolean(global.get_pointer()[2] & BUTTONS);
        this._pressWatch = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 40, () => {
            const [x, y, mods] = global.get_pointer();
            const down = Boolean(mods & BUTTONS);
            if (down && !was) {
                const a = global.stage.get_actor_at_pos(Clutter.PickMode.REACTIVE, x, y);
                if (!(a && this._surface.root.contains(a))) this._run(s => s.clickAway(now()));
            }
            was = down;
            return GLib.SOURCE_CONTINUE;
        });
    }

    _syncVisible() {
        const snap = this._state.snapshot();
        this._syncPressWatch(snap);
        // With the bar away the island slides out with it (ui/topBarHide.js), never fades on its own
        const on = snap.visible || Boolean(this.followsBar && snap.away);
        this._onVisible(snap.visible);
        // Over a fullscreen app Mutter unredirects it: nothing of the Shell draws until that is turned off
        this._setUnredirect(on && snap.fullscreen);
        if (on === this._visible) return;
        this._visible = on;
        this._surface.setVisible(on);
    }

    /** One timeout for the earliest timer the machine holds. */
    _arm() {
        if (this._timer) { GLib.Source.remove(this._timer); this._timer = 0; }
        const next = this._state.snapshot().timers[0];
        if (!next) return;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, Math.max(1, Math.ceil(next.at - now())), () => {
            this._timer = 0;
            this._run(s => s.tick(now()));
            return GLib.SOURCE_REMOVE;
        });
    }

    _setUnredirect(off) {
        if (off === Boolean(this._noUnredirect)) return;
        this._noUnredirect = off;
        if (off) global.compositor.disable_unredirect();
        else global.compositor.enable_unredirect();
    }

    destroy() {
        this._setUnredirect(false);
        this._surface.removeLayer(this._layer);
        this._d.dispose();
    }
}
