/** When UPower is about to act on an empty battery, as pure rules. Times are in seconds. */
export const START_S = 60;
export const FINAL_S = 10;
export const CARD_MS = 8000;
/** UPower waits this long after reaching its action level before it acts. */
export const ACTION_DELAY_S = 20;
const ACTION = 5; // UPower WarningLevel

/** The three keys of UPower.conf that decide when it acts, with UPower's defaults. */
export function policyFrom(conf) {
    const get = key => conf.match(new RegExp(`^${key}=(.*)$`, 'm'))?.[1].trim();
    const num = (key, fallback) => (Number.isFinite(parseFloat(get(key))) ? parseFloat(get(key)) : fallback);
    return {byPercent: get('UsePercentageForPolicy') !== 'false', actionPct: num('PercentageAction', 2), actionTime: num('TimeAction', 120)};
}

/** Seconds until the machine acts, going by one reading; null on mains power or when the reading cannot tell. */
export function secondsToAction(r, policy) {
    if (!r?.onBattery) return null;
    if (r.warning === ACTION) return ACTION_DELAY_S;
    let s = null;
    if (!policy.byPercent) s = r.timeToEmpty > 0 ? r.timeToEmpty - policy.actionTime : null;
    else if (r.rate > 0 && r.energyFull > 0) s = (r.energy - policy.actionPct / 100 * r.energyFull) / r.rate * 3600;
    return s === null ? null : Math.max(0, s) + ACTION_DELAY_S;
}

/** The shown countdown: it starts in the last minute, never goes back up, and ends when the estimate is far off again. */
export class Countdown {
    constructor() { this._end = null; }

    /** @returns {number|null} whole seconds left, or null while there is nothing to show */
    update(estimate, now) {
        if (estimate === null || (this._end !== null && estimate > 2 * START_S)) { this._end = null; return null; }
        if (this._end === null && estimate > START_S) return null;
        this._end = Math.min(this._end ?? Infinity, now + estimate);
        return Math.max(0, Math.ceil(this._end - now));
    }
}

const WORDS = {PowerOff: 'Shutting down', Hibernate: 'Hibernating'};

/** The card: the time left, large, and what happens then. `action` is UPower's GetCriticalAction. */
export function countdownAlert(clock, action, holdMs = CARD_MS) {
    return {type: 'alert', key: 'power', big: true, holdMs, title: clock, body: `${WORDS[action] ?? 'Sleeping'} soon. Plug in your charger`,
        tint: '#ff453a', icon: 'battery', act: 'Save power'};
}
