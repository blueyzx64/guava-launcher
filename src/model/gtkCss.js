// SPDX-License-Identifier: GPL-3.0-or-later
// The managed block and the rules that hide maximised windows' buttons follow Kiwi is not Apple (kem-a,
// https://github.com/kem-a/kiwi-kemma, apps/gtkThemeManager.js and css/hide-titlebar{3,4}.css, GPL-3.0-or-later).

const BEGIN = '/* Guava Launcher - window buttons: begin */';
const END = '/* Guava Launcher - window buttons: end */';
const BLOCK = /\/\* Guava Launcher - window buttons: begin \*\/[\s\S]*?\/\* Guava Launcher - window buttons: end \*\/\n?/g;

/** GTK's rules for windows in the given states (`.maximized`, `.fullscreen`): their buttons slide out of the header bar. */
function rules(version, states) {
    const sel = parts => states.flatMap(st => parts.map(p => `.${st} ${p}`)).join(',\n');
    const out = version === 4
        ? [`${sel(['headerbar windowcontrols.start'])} {\n  margin: 0 0 0 -200px;\n  opacity: 0;\n}`,
            `${sel(['headerbar windowcontrols.end'])} {\n  margin: 0 -200px 0 0;\n  opacity: 0;\n}`]
        : [`${sel(['headerbar.titlebar', '.titlebar'])} {\n  padding-left: 0;\n  padding-right: 0;\n}`,
            `${sel(['headerbar > box.left', '.titlebar > box.left'])} {\n  margin: 0 0 0 -200px;\n  opacity: 0;\n}`,
            `${sel(['headerbar > box.right', '.titlebar > box.right'])} {\n  margin: 0 -200px 0 0;\n  opacity: 0;\n}`];
    out.push(`${sel(['.titlebar.default-decoration'])} {\n  margin: -200px 0 0;\n  opacity: 0;\n}`);
    return out.join('\n');
}

/** Square window corners: libadwaita's corner variable, GTK 4's own frame, and GTK 3's decoration and title bar. */
const SHARP = {
    4: 'window.csd {\n  --window-radius: 0px;\n  border-radius: 0;\n}',
    3: 'decoration, window.csd > .titlebar, headerbar.titlebar, .titlebar:not(headerbar) {\n  border-radius: 0;\n}',
};

/** Our block for gtk-`version`.0/gtk.css, or '' when it has nothing to say. */
export function gtkBlock(version, {maximized, fullscreen, sharp = false}) {
    const states = [maximized && 'maximized', fullscreen && 'fullscreen'].filter(Boolean);
    const parts = [states.length && rules(version, states), sharp && SHARP[version]].filter(Boolean);
    return parts.length ? `${BEGIN}\n${parts.join('\n')}\n${END}\n` : '';
}

/** The user's file with our block replaced by `block` (first, so their own rules still win), the rest untouched. */
export function withBlock(original, block) { return block + original.replace(BLOCK, ''); }

const BUTTONS = ['minimize', 'maximize', 'close'];

/**
 * A window button layout (org.gnome.desktop.wm.preferences button-layout, "left:right") with all three buttons at one end:
 * right "…:minimize,maximize,close", left
 * "close,minimize,maximize:…". Other items (appmenu, icon, spacer) stay on their side.
 */
export function buttonsOn(layout, side) {
    const [left = '', right = ''] = String(layout ?? '').split(':');
    const items = s => s.split(',').map(x => x.trim()).filter(x => x && !BUTTONS.includes(x));
    const l = items(left), r = items(right);
    return side === 'left'
        ? `${['close', 'minimize', 'maximize', ...l].join(',')}:${r.join(',')}`
        : `${l.join(',')}:${[...r, ...BUTTONS].join(',')}`;
}
