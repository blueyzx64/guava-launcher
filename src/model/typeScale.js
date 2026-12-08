/**
 * Five text sizes, in points so GNOME's text scaling applies. The font family is never set: it follows the system font.
 * `fontSize(px)` maps a nominal pixel size from a layout to its step of the scale.
 */
const STEPS = [[40, 36], [20, 18], [15, 13], [13, 10.5], [12, 9.5], [0, 8.5]];

export const fontSize = px => `${STEPS.find(([from]) => px >= from)[1]}pt`;
