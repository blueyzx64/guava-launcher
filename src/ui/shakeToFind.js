// SPDX-License-Identifier: GPL-3.0-or-later
// The big pointer is the cursor theme's own large image, read from its Xcursor file; the tracker's sprite, scaled, until that has loaded.
import Clutter from 'gi://Clutter';
import Cogl from 'gi://Cogl';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Meta from 'gi://Meta';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {SHAKE_SCALE, ShakeDetector, isBlocked, pickXcursorImage} from '../model/shake.js';

Gio._promisify(Gio.File.prototype, 'load_contents_async', 'load_contents_finish');

const BUTTONS = Clutter.ModifierType.BUTTON1_MASK | Clutter.ModifierType.BUTTON2_MASK | Clutter.ModifierType.BUTTON3_MASK;
const GROW_MS = 200, SHRINK_MS = 180, HOLD_MS = 400;

// The cursor sprite drawn as actor content (as GNOME's ui/magnifier.js MouseSpriteContent does)
const SpriteContent = GObject.registerClass({Implements: [Clutter.Content]}, class GuavaSpriteContent extends GObject.Object {
    setTexture(texture, w, h) { this._texture = texture; this._w = w; this._h = h; this.invalidate(); }
    vfunc_get_preferred_size() { return this._texture ? [true, this._w, this._h] : [false, 0, 0]; }
    vfunc_paint_content(actor, node) {
        if (!this._texture) return;
        const [minF, magF] = actor.get_content_scaling_filters();
        const t = new Clutter.TextureNode(this._texture, null, minF, magF);
        node.add_child(t);
        t.add_rectangle(actor.get_content_box());
    }
});

async function loadCursor(theme, want, cancellable) {
    for (const name of [theme, 'Adwaita']) {
        const dirs = [GLib.build_filenamev([GLib.get_user_data_dir(), 'icons', name]), GLib.build_filenamev([GLib.get_home_dir(), '.icons', name]),
            ...GLib.get_system_data_dirs().map(d => GLib.build_filenamev([d, 'icons', name]))];
        for (const dir of dirs) {
            try {
                const [bytes] = await Gio.File.new_for_path(GLib.build_filenamev([dir, 'cursors', 'default'])).load_contents_async(cancellable);
                const img = pickXcursorImage(bytes, want);
                if (img) return img;
            } catch {
                if (cancellable.is_cancelled()) return null;
            }
        }
    }
    return null;
}

/**
 * Shake the pointer side to side and it grows to four times its size, then shrinks back once you stop. Never while a button is
 * held, a window is dragged, the overview is open or a modal is up.
 */
export class ShakeToFind {
    constructor({disposer, settings}) {
        this._d = disposer;
        this._settings = settings;
        this._tracker = global.backend.get_cursor_tracker();
        this._shake = new ShakeDetector();
        this._big = null;
        this._hi = null;
        this._hiKey = '';
        this._shaking = false;
        this._hidden = false;
        this._pressAt = -Infinity;
        this._shrinkId = 0;
        this._cancel = new Gio.Cancellable();
        this._iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        disposer.connect(this._tracker, 'position-invalidated', () => this._onMotion());
        disposer.connect(this._iface, 'changed::cursor-theme', () => this._preload());
        disposer.connect(this._iface, 'changed::cursor-size', () => this._preload());
        disposer.connect(Main.layoutManager, 'monitors-changed', () => this._preload());
        disposer.add(() => this._teardown());
        this._preload();
    }

    _blocked(mods) {
        const now = GLib.get_monotonic_time() / 1000;
        if (mods & BUTTONS) this._pressAt = now;
        return isBlocked({buttons: Boolean(mods & BUTTONS), grabbed: Boolean(global.display.is_grabbed?.()), sincePressMs: now - this._pressAt,
            overview: Main.overview.visible, modalCount: Main.modalCount});
    }

    _onMotion() {
        if (!this._settings.get_boolean('shake-to-find') && !this._shaking) return;
        const [x, y, mods] = global.get_pointer();
        const blocked = this._blocked(mods);
        const shaking = this._settings.get_boolean('shake-to-find') && this._shake.update(x, y, GLib.get_monotonic_time() / 1000, blocked);
        if (blocked && this._shaking) { this._shrink(); return; }
        if (this._big?.visible) this._big.set_position(x, y);
        if (shaking && !this._shaking) this._grow(x, y);
        if (shaking) this._armShrink();
    }

    _ensureBig() {
        if (this._big) return this._big;
        this._content = new SpriteContent();
        const big = new Clutter.Actor({reactive: false, visible: false});
        big.set_content_scaling_filters(Clutter.ScalingFilter.TRILINEAR, Clutter.ScalingFilter.LINEAR);
        Main.layoutManager.uiGroup.add_child(big);
        this._big = big;
        return big;
    }

    _grow(x, y) {
        const hi = this._hi;
        const sprite = this._tracker.get_sprite();
        if (!hi && !sprite) return;
        const big = this._ensureBig();
        if (hi) {
            const {image, width, height, xhot, yhot, ratio, scale} = hi;
            const w = width * ratio / scale, h = height * ratio / scale;
            big.set_content(image);
            big.set_size(w, h);
            big.set_translation(-xhot * ratio / scale, -yhot * ratio / scale, 0);
            big.set_pivot_point(w ? xhot * ratio / scale / w : 0, h ? yhot * ratio / scale / h : 0);
        } else {
            const avg = (sprite.get_width() + sprite.get_height()) / 2;
            const k = Math.max(1, Math.floor(avg / Meta.prefs_get_cursor_size() + 0.1));
            const w = sprite.get_width() / k, h = sprite.get_height() / k;
            const [hx, hy] = this._tracker.get_hot();
            this._content.setTexture(sprite, w, h);
            big.set_content(this._content);
            big.set_size(w, h);
            big.set_translation(-hx / k, -hy / k, 0);
            big.set_pivot_point(w ? hx / k / w : 0, h ? hy / k / h : 0);
        }
        big.set_position(x, y);
        big.get_parent()?.set_child_above_sibling(big, null);
        this._shaking = true;
        if (!this._hidden) { this._tracker.inhibit_cursor_visibility(); this._hidden = true; }
        if (!big.visible) { const f = hi ? 1 / SHAKE_SCALE : 1; big.set_scale(f, f); big.visible = true; }
        const to = hi ? 1 : SHAKE_SCALE;
        big.remove_all_transitions();
        big.ease({scale_x: to, scale_y: to, duration: this._ms(GROW_MS), mode: Clutter.AnimationMode.EASE_OUT_BACK});
    }

    _armShrink() {
        if (this._shrinkId) GLib.Source.remove(this._shrinkId);
        this._shrinkId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, HOLD_MS, () => { this._shrinkId = 0; this._shrink(); return GLib.SOURCE_REMOVE; });
    }

    _shrink() {
        if (this._shrinkId) { GLib.Source.remove(this._shrinkId); this._shrinkId = 0; }
        this._shaking = false;
        const big = this._big;
        const back = () => {
            if (big) big.visible = false;
            if (this._hidden && !this._shaking) { this._tracker.uninhibit_cursor_visibility(); this._hidden = false; }
        };
        if (!big?.visible) { back(); return; }
        const to = big.get_content() === this._hi?.image ? 1 / SHAKE_SCALE : 1;
        big.remove_all_transitions();
        big.ease({scale_x: to, scale_y: to, duration: this._ms(SHRINK_MS), mode: Clutter.AnimationMode.EASE_IN_QUAD,
            onComplete: () => { if (!this._shaking) back(); }});
    }

    _ms(ms) { return St.Settings.get().enable_animations ? Math.round(ms * St.Settings.get().slow_down_factor) : 0; }

    /** The theme's cursor at the big size, loaded ahead so the shake has it. */
    _preload() {
        let scale = 1;
        for (let i = 0; i < global.display.get_n_monitors(); i++) scale = Math.max(scale, global.display.get_monitor_scale(i));
        const want = Math.ceil(Meta.prefs_get_cursor_size() * SHAKE_SCALE * scale);
        const theme = this._iface.get_string('cursor-theme');
        const key = `${theme}:${want}:${scale}`;
        if (key === this._hiKey) return;
        this._hiKey = key;
        this._hi = null;
        const cancel = this._cancel;
        loadCursor(theme, want, cancel).then(img => {
            if (cancel.is_cancelled() || this._hiKey !== key || !img) return;
            const ctx = global.stage.context.get_backend().get_cogl_context();
            const image = St.ImageContent.new_with_preferred_size(img.width, img.height);
            image.set_bytes(ctx, new GLib.Bytes(img.pixels), Cogl.PixelFormat.BGRA_8888_PRE, img.width, img.height, img.width * 4);
            this._hi = {image, width: img.width, height: img.height, xhot: img.xhot, yhot: img.yhot, ratio: want / Math.max(want, img.nominal), scale};
        }).catch(e => console.warn(`guava-launcher: big pointer not loaded: ${e.message}`));
    }

    _teardown() {
        this._cancel.cancel();
        if (this._shrinkId) GLib.Source.remove(this._shrinkId);
        this._shrinkId = 0;
        if (this._hidden) this._tracker.uninhibit_cursor_visibility();
        this._hidden = false;
        this._big?.destroy();
        this._big = null;
    }
}
