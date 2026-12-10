/** Live activities: each shows as a bubble next to the pill, with a +N badge when there are more. */
export const KINDS = Object.freeze(['media', 'nav', 'timer', 'downloads', 'rec', 'desktop', 'power']);
/** Tools that run while on (screen ruler, text capture): only ever background activities. */
export const TOOLS = Object.freeze(['ocr', 'ruler', 'color']);

export class Activities {
    constructor() {
        this._order = []; // kinds, foreground first
        this._data = new Map();
        this._tools = new Set();
    }

    has(kind) { return this._data.has(kind); }
    data(kind) { return this._data.get(kind); }
    get foreground() { return this._order[0] ?? null; }
    get size() { return this._order.length; }

    /** A new activity takes the foreground; the previous one is pushed to the background. */
    start(kind, data = {}) {
        if (!KINDS.includes(kind)) throw new RangeError(`unknown activity: ${kind}`);
        if (this._data.has(kind)) return this.update(kind, data);
        this._order.unshift(kind);
        this._data.set(kind, {...data});
        return true;
    }

    update(kind, patch) {
        if (!this._data.has(kind)) return false;
        this._data.set(kind, {...this._data.get(kind), ...patch});
        return true;
    }

    end(kind) {
        if (!this._data.delete(kind)) return false;
        this._order = this._order.filter(k => k !== kind);
        return true;
    }

    /** Clicking an orb: that activity comes to the front, the old front goes behind. */
    bringToFront(kind) {
        if (!this._data.has(kind) || this._order[0] === kind) return false;
        this._order = [kind, ...this._order.filter(k => k !== kind)];
        return true;
    }

    startTool(kind) {
        if (!TOOLS.includes(kind)) throw new RangeError(`unknown tool: ${kind}`);
        this._tools.add(kind);
    }

    endTool(kind) { return this._tools.delete(kind); }
    hasTool(kind) { return this._tools.has(kind); }

    /**
     * Left orb = first background activity, right orb = second; the battery countdown comes first of all, then running tools. `current` (the open card's activity) and
     * every kind in `skip` are left out. Pass null while the island shows nothing of its own: every live activity moves into an orb.
     * @returns {{left:string|null, right:string|null, more:number}} */
    orbs(current = this.foreground, skip = []) {
        // Hidden windows are never an orb: they have their own circle beside the pill
        const bg = [...(this._data.has('power') ? ['power'] : []), ...TOOLS.filter(t => this._tools.has(t)),
            ...this._order.filter(k => k !== current && !skip.includes(k) && k !== 'desktop' && k !== 'power')];
        return {left: bg[0] ?? null, right: bg[1] ?? null, more: Math.max(0, bg.length - 2)};
    }
}

export function formatClock(sec) {
    const s = Math.max(0, Math.round(sec));
    const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    const mm = String(m).padStart(h ? 2 : 1, '0'), ss = String(r).padStart(2, '0');
    return h ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/** The turn glyph of a navigation instruction: left and right win over "straight"; no direction at all is straight on. */
export function turnGlyph(instruction = '') {
    const t = String(instruction).toLowerCase();
    if (/u-?\s?turn|turn around/.test(t)) return 'uturn';
    if (/\bleft\b/.test(t)) return 'turnLeft';
    if (/\bright\b/.test(t)) return 'turn';
    return 'straight';
}
