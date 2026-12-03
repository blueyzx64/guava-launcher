import {PILL} from './pillTokens.js';
import {clamp01} from './math.js';

/**
 * What each peek shows, as pure data: GNOME's own signals (OSD calls, notifications, network, Bluetooth...) become
 * pillState events here, and events become texts and sizes. No Clutter in this file.
 * Event shapes: {type: 'osd', kind, v, pct, segs} {type: 'status', icon, tint, cat, text, right}
 * {type: 'notice', app, title, body, gicon, tint, onOpen, onDismiss} {type: 'alert', title, body, tint, act, onAct}
 * {type: 'shot', content, title, onOpen}.
 */

const SEGS = PILL.content.osd.segs;

// Icon name prefixes GNOME's OSD calls use (gnome-settings-daemon media keys), by level kind
const LEVEL_ICONS = [['audio-volume', 'volume'], ['display-brightness', 'brightness'], ['keyboard-brightness', 'kbd']];

/** The level kind of an OSD icon name, or null when the icon is not a level indicator. */
export function osdKind(iconName = '') {
    return LEVEL_ICONS.find(([prefix]) => iconName.startsWith(prefix))?.[1] ?? null;
}

/**
 * GNOME's OsdWindowManager.show(monitor, icon, label, level, maxLevel) as a pill event: a level kind becomes an OSD,
 * the microphone key and other level-less indicators become a status, anything we cannot read is null
 * (the caller then lets GNOME show its own OSD).
 */
export function fromOsd({iconName = '', level = null, maxLevel = 1, label = ''}) {
    const kind = osdKind(iconName);
    const hasLevel = typeof level === 'number';
    // GNOME 50's brightness OSD calls show() with no maxLevel, which osdWindow.js turns into -1
    if (!(maxLevel > 0)) maxLevel = 1;
    if (kind && hasLevel) {
        const v = clamp01(level / maxLevel);
        return {type: 'osd', kind, v, pct: Math.round(clamp01(level) * 100), segs: Math.round(v * SEGS)};
    }
    if (iconName.startsWith('microphone-sensitivity')) {
        const muted = iconName.includes('muted');
        return {type: 'status', icon: muted ? 'micOff' : 'mic', tint: muted ? '#ff453a' : '#8e8e93', cat: 'Microphone', text: muted ? 'Microphone muted' : 'Microphone on'};
    }
    if (!hasLevel && label) return {type: 'status', icon: 'check', tint: '#8e8e93', cat: 'System', text: label};
    if (hasLevel && label) return {type: 'osd', kind: iconName || 'level', v: clamp01(level / maxLevel), pct: Math.round(clamp01(level) * 100), segs: 0};
    return null;
}

/** The number at the right of an OSD: percent, or n/3 for the keyboard light. */
export function osdLabel(ev) {
    if (ev.kind === 'kbd') return ev.segs ? `${ev.segs}/${SEGS}` : 'off';
    return String(ev.pct);
}

/** 'shot' for GNOME's own screenshot notification, 'alert' for critical ones, else 'notice'. */
export function classifyNotice({iconName = '', hasImage = false, critical = false}) {
    if (iconName === 'screenshooter-symbolic' && hasImage) return 'shot';
    return critical ? 'alert' : 'notice';
}

/** The shape a peek wants: its token size; a status is as wide as its text. */
export function peekSize(ev) {
    if (ev.type === 'status') return {...PILL.size.status, w: PILL.status.width(ev.text ?? '', ev.right ?? '')};
    if (ev.type === 'copy') return {...PILL.size.copy, w: PILL.copy.width(ev.title ?? '', ev.body ?? '', Math.min(2, ev.actions?.length ?? 0))};
    return {...PILL.size[ev.type]};
}

const TILES = ['#2a9d5c', '#34c759', '#3a6df0', '#56ccf2', '#2d9cdb', '#bf5af2', '#ff9f0a', '#e5483b'];
/** A stable tile colour for an app that has no icon. */
export function tileColor(name = '') {
    let h = 0;
    for (const ch of name) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return TILES[h % TILES.length];
}

/** The notice header: 'App · Title', or whichever part exists. */
export function noticeTitle({app = '', title = ''}) {
    return app && title && app !== title ? `${app} \u00b7 ${title}` : title || app;
}

export function minutesText(secs) {
    const m = Math.round(secs / 60);
    if (m < 60) return `${Math.max(1, m)} min`;
    return m % 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m / 60} h`;
}

/** UPower's low-battery warning as an alert. */
export function lowBatteryAlert({pct, secs = 0}) {
    const left = pct > 0 ? `${pct}% left` : 'Almost empty';
    return {type: 'alert', title: 'Battery low', body: secs > 0 ? `${left}, about ${minutesText(secs)}` : left, tint: '#ff453a', icon: 'battery', act: 'Power saver'};
}

/** The countdown ran out: a pinned alert whose action starts the same countdown again. */
export function timerDoneAlert(totalSec) {
    const s = Math.max(0, Math.round(totalSec));
    const m = Math.floor(s / 60), r = s % 60;
    const len = m && r ? `${m} min ${r} s` : m ? `${m} min` : `${r} s`;
    return {type: 'alert', title: 'Timer done', body: `Your ${len} timer is up`, tint: '#ff9f0a', icon: 'timer', act: 'Restart'};
}

/** '48 MB', '1.2 GB', '640 KB' (decimal units, as Files shows them). */
export function sizeText(bytes) {
    const b = Math.max(0, Number(bytes) || 0);
    if (b >= 1e9) return `${(b / 1e9).toFixed(1)} GB`;
    if (b >= 1e6) return `${Math.round(b / 1e6)} MB`;
    if (b >= 1e3) return `${Math.round(b / 1e3)} KB`;
    return `${b} B`;
}

/** A download finished (size on the right). */
export const downloadDoneStatus = (name, bytes) => ({
    type: 'status', icon: 'downloads', tint: '#0a84ff', cat: 'Downloads', text: `${name} downloaded`, right: bytes > 0 ? sizeText(bytes) : '',
});

const POWER = {1: 'Charging', 2: 'On battery', 4: 'Fully charged'};
/** Plug / unplug as a status; null for states that are not announced. */
export function chargerStatus(state, pct = 0) {
    if (!POWER[state]) return null;
    return {type: 'status', icon: state === 2 ? 'battery' : 'charging', tint: state === 2 ? '#8e8e93' : '#30d158', cat: 'Power', text: POWER[state], right: pct > 0 ? `${pct}%` : ''};
}

/** Wi-Fi switch or connection change between two snapshots {wifi: bool, primary: {name, wireless}|null}. */
export function networkStatus(prev, cur) {
    if (prev.wifi !== cur.wifi) return {type: 'status', icon: 'wifi', tint: '#0a84ff', cat: 'Wi-Fi', text: cur.wifi ? 'Wi-Fi on' : 'Wi-Fi off'};
    const was = prev.primary?.name, now = cur.primary?.name;
    if (now && now !== was) return {type: 'status', icon: cur.primary.wireless ? 'wifi' : 'ethernet', tint: '#0a84ff', cat: cur.primary.wireless ? 'Wi-Fi' : 'Network', text: `Connected to ${now}`};
    if (was && !now) return {type: 'status', icon: prev.primary.wireless ? 'wifi' : 'ethernet', tint: '#8e8e93', cat: prev.primary.wireless ? 'Wi-Fi' : 'Network', text: 'Disconnected'};
    return null;
}

export const bluetoothDeviceStatus = (alias, connected, pct = 0) => ({
    type: 'status', icon: 'bluetooth', tint: '#0a84ff', cat: 'Bluetooth', text: `${alias || 'Device'} ${connected ? 'connected' : 'disconnected'}`, right: connected && pct > 0 ? `${pct}%` : '',
});
export const bluetoothPowerStatus = on => ({type: 'status', icon: 'bluetooth', tint: '#0a84ff', cat: 'Bluetooth', text: on ? 'Bluetooth on' : 'Bluetooth off'});
export const inputSourceStatus = name => ({type: 'status', icon: 'keyboard', tint: '#8e8e93', cat: 'Keyboard', text: 'Input source', right: name});
export const dndStatus = on => ({type: 'status', icon: 'dnd', tint: '#5e5ce6', cat: 'Focus', text: on ? 'Do Not Disturb on' : 'Do Not Disturb off'});
