/**
 * Which cards the user opens, as frecency scores (the scheme GNOME's Shell.AppUsage and browser address bars use): every opening
 * adds 1, and scores halve every HALF_LIFE_DAYS, so recent habits outrank old ones. Pure; the caller persists `toJSON()`.
 */
export const HALF_LIFE_DAYS = 7;
const DAY_MS = 86400000;
const MAX_KEYS = 16;

export class PanelUsage {
    /** @param {string} [json] a previous toJSON() */
    constructor(json) {
        this._s = {};
        try {
            const o = JSON.parse(json || '{}');
            for (const [k, v] of Object.entries(o)) if (Number.isFinite(v?.s) && Number.isFinite(v?.t)) this._s[k] = {s: v.s, t: v.t};
        } catch {
            this._s = {};
        }
    }

    _decayed({s, t}, now) { return s * 0.5 ** (Math.max(0, now - t) / (HALF_LIFE_DAYS * DAY_MS)); }

    /** One opening of `key` at `now` (ms). */
    record(key, now) {
        const e = this._s[key];
        this._s[key] = {s: (e ? this._decayed(e, now) : 0) + 1, t: now};
        const keys = Object.keys(this._s);
        if (keys.length > MAX_KEYS) {
            keys.sort((a, b) => this._decayed(this._s[a], now) - this._decayed(this._s[b], now));
            for (const k of keys.slice(0, keys.length - MAX_KEYS)) delete this._s[k];
        }
    }

    score(key, now) { const e = this._s[key]; return e ? this._decayed(e, now) : 0; }

    /**
     * The `n` cards most likely to open next: cards of something running now first (the media card while music plays), then the rest
     * of `candidates` by score; ties keep the candidates' order (the default guess for a new user).
     */
    predict(candidates, live, n, now) {
        const liveSet = new Set(live);
        return candidates.map((k, i) => ({k, i, live: liveSet.has(k), s: this.score(k, now)}))
            .sort((a, b) => (b.live - a.live) || (b.s - a.s) || (a.i - b.i))
            .slice(0, n).map(x => x.k);
    }

    toJSON() {
        const o = {};
        for (const [k, {s, t}] of Object.entries(this._s)) o[k] = {s: Math.round(s * 1000) / 1000, t};
        return JSON.stringify(o);
    }
}
