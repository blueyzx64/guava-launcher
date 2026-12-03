import {noticeTitle, tileColor} from './pillPeeks.js';
import {PILL} from './pillTokens.js';

/** What the stack under the pill shows, as pure data: each card's text and tile, where it goes, the hover area, swipe dismissal. */
const S = PILL.stack;
const OSD_NAMES = {volume: 'Volume', brightness: 'Brightness', kbd: 'Keyboard light'};
const GREY = '#636366';

/**
 * The card for an event: {cat, title, body, right, tile, bar, segs, actions, cue}. cue: up to three round buttons {label, glyph}.
 * tile: {kind: 'initial'|'gicon'|'glyph'|'image'|'osd', ...}; bar is a level 0..1 or null; segs is the lit count of 3 or -1.
 */
export function cardModel(ev) {
    const card = {cat: '', title: '', body: '', right: 'now', tile: null, bar: null, segs: -1, actions: null, cue: null, alert: false};
    switch (ev.type) {
    case 'notice': {
        const name = ev.app || ev.title || '';
        Object.assign(card, {cat: (ev.app || 'Notification').toUpperCase(), title: ev.title ?? '', body: ev.body ?? '',
            tile: ev.gicon ? {kind: 'gicon', gicon: ev.gicon} : {kind: 'initial', letter: (name || '?')[0].toUpperCase(), tint: ev.tint ?? tileColor(name)}});
        break;
    }
    case 'shot':
        Object.assign(card, {cat: 'SCREENSHOT', title: ev.title ?? 'Screenshot captured', body: ev.where ?? '', tile: {kind: 'image', content: ev.content ?? null},
            cue: ev.actions?.length ? cueButtons(ev.actions) : null});
        break;
    case 'status':
        Object.assign(card, {cat: (ev.cat || 'System').toUpperCase(), title: ev.text ?? '', right: ev.right || 'now', tile: {kind: 'glyph', glyph: ev.icon || 'check', tint: ev.tint || GREY}});
        break;
    case 'osd': {
        const kbd = ev.kind === 'kbd';
        Object.assign(card, {cat: (OSD_NAMES[ev.kind] ?? 'Level').toUpperCase(), tile: {kind: 'osd', name: ev.kind, gicon: ev.gicon ?? null, tint: GREY},
            right: kbd ? (ev.segs ? `${ev.segs} of 3` : 'Off') : `${ev.pct ?? Math.round((ev.v ?? 0) * 100)}%`,
            bar: kbd ? null : ev.v ?? 0, segs: kbd ? ev.segs ?? 0 : -1});
        break;
    }
    case 'copy':
        Object.assign(card, {cat: (ev.title || 'Copied').toUpperCase(), title: ev.body ?? '', right: '',
            tile: {kind: 'glyph', glyph: ev.icon || 'clipboard', tint: '#3a3f47'}, cue: cueButtons(ev.actions ?? [])});
        break;
    case 'cue':
        Object.assign(card, {cat: (ev.title || 'Suggestion').toUpperCase(), title: ev.detail ?? '', right: '',
            tile: {kind: 'glyph', glyph: ev.icon || 'check', tint: ev.tint || GREY},
            cue: cueButtons(ev.actions ?? [])});
        break;
    default: // alert
        Object.assign(card, {cat: 'ALERT', title: ev.title ?? '', body: ev.body ?? '', alert: true,
            tile: ev.gicon ? {kind: 'gicon', gicon: ev.gicon} : {kind: 'glyph', glyph: ev.icon || 'warning', tint: ev.tint || '#ff453a'},
            actions: {dismiss: 'Dismiss', act: ev.act || ''}});
    }
    return card;
}

function cueButtons(actions) { return actions.slice(0, S.cue.max).map(a => ({label: a.label, glyph: a.glyph})); }

/** The title row of an accessible name, e.g. 'Mail \u00b7 Invoice' (screen readers get the whole card as one label). */
export const cardLabel = ev => (ev.type === 'notice' ? noticeTitle(ev) : ev.title ?? ev.text ?? ev.type) + (ev.body || ev.detail ? `: ${ev.body || ev.detail}` : '');

/** Where every card goes: {id, y, scale, o (card opacity), c (content opacity: only the front card, or all while listed), xo (x button)}. */
export function cardTargets(stack, hovered) {
    return stack.map((c, i) => ({
        id: c.id, y: c.y, scale: c.scale, o: c.visible ? 1 : 0, c: hovered || i === 0 ? 1 : 0, xo: hovered ? 1 : 0,
    }));
}

/** The "+N more" pill's text; empty hides it. @param {number} more cards beyond the three that show */
export const moreText = more => (more > 0 ? `+${more} more` : '');

/** Height of the hover area (px, from the first card's top), so it covers the gaps and the "+N more" pill. */
export function stackExtent(n, hovered) {
    if (n <= 0) return 0;
    if (hovered) return n * (S.card.h + S.gap) - S.gap;
    const base = S.card.h + Math.min(S.shown - 1, n - 1) * S.peek;
    return n > S.shown ? base + S.more.gap + S.more.h : base;
}

/** Where the "+N more" pill sits (y from the first card's top). */
export const moreY = () => S.card.h + (S.shown - 1) * S.peek + S.more.gap;

/** The fold of a collapsed stack: card i (0 = front) first folds into the front card's place, then every card tucks under the pill. */
export function foldSteps(i, y0 = 0) {
    return {
        fold: {y: y0, scale: i ? S.fold.behindScale : 1, o: i ? 0 : 1, c: i ? 0 : 1},
        tuck: {y: S.tuck.y, scale: S.tuck.scale, o: 0},
    };
}

/** Card opacity while it is dragged sideways. */
export const swipeOpacity = dx => 1 - Math.min(1 - S.swipe.minOpacity, Math.abs(dx) / S.swipe.fadeOverPx);

/**
 * What a released swipe does. dx px from where the press began, vx px/ms (signed). Dismiss past 90 px, or fast (> 0.11 px/ms)
 * in the direction of travel once it has moved at all. dir is -1 / 1 for a fling, 0 when the card goes back.
 */
export function swipeOutcome(dx, vx = 0) {
    const sw = S.swipe;
    const far = Math.abs(dx) > sw.minPx;
    const flick = Math.abs(vx) > sw.minVelocity && Math.abs(dx) > sw.minVelocityPx && Math.sign(vx) === Math.sign(dx);
    return far || flick ? {dismiss: true, dir: Math.sign(dx)} : {dismiss: false, dir: 0};
}

/**
 * Release velocity (px/ms) of a drag from its recent {t (ms), dx} samples: the slope over the last 120 ms, zero when the
 * pointer rested before letting go or there are fewer than two samples.
 */
export function releaseVelocity(samples, now) {
    const win = S.swipe.velocityWindowMs;
    const recent = samples.filter(p => now - p.t <= win);
    if (recent.length < 2) return 0;
    const a = recent[0], b = recent.at(-1);
    return b.t > a.t ? (b.dx - a.dx) / (b.t - a.t) : 0;
}

export const badgeText = n => `+${n}`;
