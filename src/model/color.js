// Colours read off the screen (the color picker).

/** [r, g, b] (0-255) -> '#RRGGBB', upper case. */
export function hexColor([r, g, b]) {
    const h = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return `#${h(r)}${h(g)}${h(b)}`.toUpperCase();
}
