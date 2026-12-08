/** Every number the pill needs. Springs: duration in seconds and bounce. */
const freeze = o => {
    for (const v of Object.values(o)) if (v && typeof v === 'object') freeze(v);
    return Object.freeze(o);
};

const place = {top: 6};

/** The pill's top edge: (top bar height - resting pill height) / 2, so the pill sits in the middle of the top bar. */
export function setPillTop(barHeight) {
    const h = PILL.size.idle.h;
    place.top = barHeight >= h ? Math.round((barHeight - h) / 2) : 6;
    return place.top;
}

export const PILL = freeze({
    // The island's colour (sRGB 0-255): GNOME's overview search field at rest, its popover colour once it grows
    fill: {rest: [64, 64, 69], open: [54, 54, 58]},
    // 'press' is an ease-out, not a spring
    // 140 ms after an alert peeks, the pill's centre is released at -700 px/s on the peek spring
    alertNudge: {delayMs: 140, velocity: -700},
    // Gel-like but quick: what arrives overshoots a little; what leaves does not
    spring: {
        press: {duration: 0.14},
        rebound: {duration: 0.36, bounce: 0.3}, // let go after a press
        materialize: {duration: 0.36, bounce: 0.18}, // a GNOME surface arriving on glass (ui/glass/motion.js)
        snap: {duration: 0.24, bounce: 0},
        fast: {duration: 0.28, bounce: 0.1},
        open: {duration: 0.36, bounce: 0.16},
        close: {duration: 0.28, bounce: 0},
        morph: {duration: 0.34, bounce: 0.13},
        peek: {duration: 0.36, bounce: 0.16},
        detach: {duration: 0.36, bounce: 0.18},
        overview: {duration: 0.30, bounce: 0},
        release: {duration: 0.28, bounce: 0},
        outline: {duration: 0.30, bounce: 0},
    },
    heightLead: 1.08, // height runs at duration * 1.08

    size: {
        // 26 high in the 36 px bar: 5 px above and below; "Search" and the time
        idle: {w: 164, h: 26, r: 13},
        compact: {w: 164, h: 26, r: 13}, // the resting pill while media plays (art, EQ)
        osd: {w: 300, h: 26, r: 13}, // the slim states are as tall as the resting island: centred in the bar
        status: {w: 260, h: 26, r: 13},
        notice: {w: 400, h: 72, r: 30},
        alert: {w: 420, h: 112, r: 30},
        shot: {w: 300, h: 226, r: 24},
        copy: {w: 360, h: 26, r: 13}, // the copy alert: a slim pill like "Opening <app>", as wide as its words and buttons
    },
    // The resting row (ui/islandRest.js): the field 12 px in from the left end, the time 4 px in from the right (its button pads it)
    rest: {inset: 2, fieldInset: 9, glyph: 12, timeH: 20},
    // px from the screen top: centred in the top bar (setPillTop, measured when the pill is built); 6 until then
    get top() { return place.top; },
    scale: {hover: 1.03, press: 0.97}, // shape scale, not the actor
    // Fixed actors, never resized: the root is the largest state (alert pill 112 + 8 + a six-card hover list = 608, plus margin), the
    // shape layer what the shader draws (the tallest panel is Paste as with seven formats and the Case row, 517, plus the 6 px top)
    surface: {w: 760, h: 640, shapeH: 560},

    // The open states: the pill's own shape grows into the panel; content comes in from
    // 0.92 and -6 px at 35 % of the shape spring, leaves in 100 ms at 0.96. In the overview the island stays as it is on the desktop,
    // in the top bar
    panel: {radius: 28, inScale: 0.92, inY: -6, inAt: 0.35, inMs: 200, outMs: 100, outScale: 0.96},

    // Width follows the text, clamped
    // The copy alert's width: glyph and padding, the words (title, then the copied text muted), 30 per round button
    copy: {
        minW: 240, maxW: 480, base: 70, perChar: 7.6, bodyChars: 36, btn: 30,
        width(title, body, buttons) {
            const c = PILL.copy;
            const chars = title.length + 1 + Math.min(c.bodyChars, body.length);
            return Math.round(Math.min(c.maxW, Math.max(c.minW, c.base + chars * c.perChar + buttons * c.btn)));
        },
    },
    status: {
        minW: 200, maxW: 420, base: 70, perChar: 7.6, perCharRight: 7.5, rightGap: 10,
        width(text, right = '') {
            const s = PILL.status;
            const raw = s.base + text.length * s.perChar + (right ? right.length * s.perCharRight + s.rightGap : 0);
            return Math.round(Math.min(s.maxW, Math.max(s.minW, raw)));
        },
    },

    // As tall as the resting island, so every circle sits centred in the bar with it
    orb: {size: 26, gap: 8},
    // The neck is only there while a circle leaves or rejoins the pill: full while it overlaps the pill, gone by the 8 px rest gap,
    // so every circle at rest is detached
    goo: {k: 18, snapMin: 1, snapMax: 8, ghostK: 6},

    // the Caps Lock circle
    caps: {size: 26, gap: 8, pushOut: 34, fadeMs: 160, hideDelayMs: 1300, gooMin: 1, gooMax: 8, glyph: 12},

    // Activity bubbles: an orb rests out + size/2 px from the pill's edge, hides tucked 22 px inside it
    bubble: {
        out: 21, tuck: 18, glyph: 14, fadeMin: 1, fadeMax: 6, // the glyph fades in as the gap passes 1-6 px
        badge: {size: 16, outset: 4}, // +N on the right orb, hanging 4 px over its top-right corner
        press: 0.94, text: 10,
    },
    // Bubble -> card: the ghost shrinks with 'press', the card's content scales with the shape
    morph: {minSize: 24, ghost: {duration: 0.16, bounce: 0}, contentFrom: 0.2, contentTo: 0.6, contentOutS: 0.1, outScale: 0.96, cardTop: 6},

    stack: {
        card: {w: 380, h: 72}, gap: 10, peek: 12, depth: 0.05, shown: 3, max: 6,
        clockMs: 4000, minAfterHoverMs: 1000, foldMs: 160, tuckMs: 240,
        queueMax: 20, osdStaleMs: 1500, drainDelayMs: 260,
        // In px and seconds (curves: model/ease.js)
        below: 8, // pill bottom to the first card
        enter: {y: -50, scale: 0.9, staggerS: 0.08, fadeS: 0.22}, // starts tucked under the pill, 80 ms between cards of one batch
        leave: {y: -43, scale: 0.9, fadeS: 0.2, spring: {duration: 0.3, bounce: 0}}, // back up under the pill
        fold: {behindScale: 0.95, behindFadeS: 0.14, contentFadeS: 0.16, tuckAtS: 0.15, squashAtS: 0.19, squashHoldS: 0.09},
        tuck: {y: -54, scale: 0.86, fadeS: 0.2},
        swipe: {minPx: 90, minVelocity: 0.11, minVelocityPx: 24, flingPx: 420, fadeOverPx: 300, minOpacity: 0.3, thresholdPx: 8, velocityWindowMs: 120}, // velocity px/ms
        more: {w: 80, h: 20, gap: 8},
        x: {size: 28, offset: -10}, // dismiss button on hover: 28 px target, centred on the card's corner
        // The badge's centre is 3 px inside the pill's right end and 9 px below its top edge, never closer than 4 px to the screen's edge
        badge: {size: 18, hit: 30, rightInset: 3, centerY: 9, edge: 4,
            showSpring: {duration: 0.36, bounce: 0.3}, hideS: 0.12, from: 0.4},
        tile: 40, tileRadius: 11, pad: 14,
        cue: {max: 4, btn: 32, gap: 6, ms: 9000},
        shotCueMs: 2500, // a screenshot's cue finds its card (either may come first) within this time
    },

    // Alert 0 means pinned
    peekMs: {osd: 1200, status: 1600, notice: 4000, shot: 3000, alert: 0, copy: 2500},

    // Content choreography of a peek (seconds): out 100 ms at 0.96, in 200 ms from 0.92, -6 px
    content: {
        out: {duration: 0.07, bounce: 0}, outScale: 0.96,
        fade: {duration: 0.12, bounce: 0}, inScale: 0.92, inY: -6, inAt: 0.35, // inAt: fraction of the shape spring's duration
        bar: {duration: 0.2, bounce: 0}, pop: {from: 1.25, spring: {duration: 0.2, bounce: 0.3}},
        osd: {barW: 210, segs: 3}, // 300 - 2 x 12 padding - 20 icon - 26 number - 2 x 10 gap
        shot: {imgW: 276, imgH: 172, imgR: 14},
    },
});
