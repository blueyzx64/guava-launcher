import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {describe} from './model/clipHistory.js';
import {setInk} from './model/ink.js';
import {Disposer} from './lib/disposer.js';
import {Activities} from './model/activities.js';
import {ICON} from './model/icons.js';
import {GENIE} from './model/genie.js';
import {PILL, setPillTop} from './model/pillTokens.js';
import {AppIndex} from './ui/appIndex.js';
import {disposeCoverArt} from './ui/coverArt.js';
import {closePictures} from './ui/picture.js';
import {ClipboardService} from './ui/clipboard.js';
import {DesktopSource} from './ui/sources/desktop.js';
import {DownloadsSource} from './ui/sources/downloads.js';
import {MprisSource} from './ui/sources/mpris.js';
import {NotificationSource} from './ui/sources/notifications.js';
import {OsdSource} from './ui/sources/osd.js';
import {BatteryCountdown} from './ui/sources/battery.js';
import {PowerSource} from './ui/sources/power.js';
import {CapsSource} from './ui/sources/caps.js';
import {BluetoothSource, DndSource, InputSource, NetworkSource} from './ui/sources/status.js';
import {PublishSource} from './ui/sources/publish.js';
import {ScreencastSource} from './ui/sources/screencast.js';
import {WorkspaceSource} from './ui/sources/workspaces.js';
import {QuickSettings} from './ui/sources/quickSettings.js';
import {TimerSource} from './ui/sources/timer.js';
import {Ocr} from './ui/tools/ocr.js';
import {ColorPicker} from './ui/tools/colorPicker.js';
import {Cues} from './ui/cues.js';
import {Ruler} from './ui/tools/ruler.js';
import {PillEvents} from './ui/pillEvents.js';
import {PillPanels} from './ui/pillPanels.js';
import {PillSurface} from './ui/pillSurface.js';
import {setGlassLook} from './ui/glass/glassView.js';
import {TopBar} from './ui/topBar.js';
import {IslandRest} from './ui/islandRest.js';
import {TopBarHide} from './ui/topBarHide.js';
import {CapsBadge} from './ui/capsBadge.js';
import {SystemSearch} from './ui/systemSearch.js';
import {BarOverflow} from './ui/barOverflow.js';
import {AppGridOff} from './ui/appGridOff.js';
import {TopBarTools} from './ui/topBarTools.js';
import {WindowControls} from './ui/windowControls.js';
import {ShellGlass, otherGlass} from './ui/shellGlass.js';
import {ShakeToFind} from './ui/shakeToFind.js';
import {CalendarLend} from './ui/calendarCard.js';
import {OverviewQuery} from './ui/overviewQuery.js';
import {MagicLamp} from './ui/magicLamp.js';
import {OverviewWindows} from './ui/overviewWindows.js';
import {WindowFocus} from './ui/windowFocus.js';
import {WindowPhysics} from './ui/windowPhysics.js';
import {DesktopFlight} from './ui/desktopFlight.js';
import {Shortcuts} from './ui/shortcuts.js';
import {ResizeMotion, WindowSpaces} from './ui/windowMotion.js';
import {WindowEffects} from './ui/windowEffects.js';

// How long a hidden island stays visible after a window has flowed into or out of it
const ARRIVE_LINGER_MS = 700;

export class Controller {
    constructor(ext) {
        this._d = new Disposer({removeSource: id => { if (GLib.MainContext.default().find_source_by_id(id)) GLib.Source.remove(id); }});
        this._settings = ext.getSettings();
    }

    enable() {
        const d = this._d;
        this._landOnDesktop();
        // GNOME disables extensions only after tearing down the panel and windows: undo everything while they are still alive
        d.connect(global, 'shutdown', () => this.disable());

        const activities = new Activities();
        const changed = () => { this._panels?.refreshActivity(); this._peeks?.bubbles?.sync(); this._tools?.sync(); };
        const src = {disposer: d, activities, onChange: changed, feed: () => this._peeks?.feed ?? null};
        const panels = () => this._panels;
        this._services = {
            apps: new AppIndex(),
            system: new SystemSearch(),
            activities,
            settings: this._settings,
            mpris: new MprisSource(src),
            timer: new TimerSource(src),
            downloads: new DownloadsSource(src),
            quickSettings: new QuickSettings(),
            clip: new ClipboardService({disposer: d, onCopy: (e, title) => this._copyAlert(e, title)}),
            refresh: changed,
            toast: text => this._peeks?.feed.status({icon: 'check', tint: '#30d158', cat: 'Guava', text}),
            // A Super tap inside a panel or card (its grab keeps Mutter's overlay-key away)
            superTap: () => { if (this._settings.get_boolean('super-opens-search')) this._toggleSearch(); },
            overviewTap: () => this._toggleOverview(),
            opening: app => { if (app?.name) this._peeks?.feed.status({icon: 'allApps', tint: '#f4f6f8', cat: 'Apps', text: `${app.running ? 'Switching to' : 'Opening'} ${app.name}`, gicon: app.gicon ?? null}); },
            actions: {
                overview: () => Main.overview.show(),
                screenshot: () => Main.screenshotUI.open().catch(e => console.error(`guava-launcher: screenshot: ${e}`)),
            },
        };
        const notif = new Gio.Settings({schema_id: 'org.gnome.desktop.notifications'});
        this._services.inbox = {
            list: () => this._peeks?.snapshot.inbox ?? [],
            clear: () => this._peeks?.clearInbox(),
            dnd: () => !notif.get_boolean('show-banners'),
            setDnd: on => notif.set_boolean('show-banners', !on),
        };
        const toIsland = () => true;
        const arrive = () => this._peeks?.arrive(GENIE.minimizeMs + ARRIVE_LINGER_MS);
        this._services.desktop = new DesktopSource({...src, pillRect: () => this._pillRect(), toIsland, arrive});
        new PublishSource(src);
        // A tool started from a panel waits for the island to fold back, so the capture shows the resting island
        const settled = fn => {
            if (this._toolWait) GLib.Source.remove(this._toolWait);
            this._toolWait = 0;
            if (!this._pill?.animating) { fn(); return; }
            let n = 0;
            this._toolWait = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 30, () => {
                if (this._pill?.animating && ++n < 40) return GLib.SOURCE_CONTINUE;
                this._toolWait = 0;
                fn();
                return GLib.SOURCE_REMOVE;
            });
        };
        d.add(() => { if (this._toolWait) GLib.Source.remove(this._toolWait); this._toolWait = 0; });
        const ruler = new Ruler({disposer: d, activities, onChange: changed, notify: t => this._services.toast(t)});
        const ocr = new Ocr({disposer: d, activities, onChange: changed, notify: t => this._services.toast(t),
            copy: t => { this._services.clip.announceNext('Text extracted'); this._services.clip.write(t); }});
        const color = new ColorPicker({disposer: d, activities, onChange: changed,
            notify: (t, hex) => (hex ? this._peeks?.feed.status({icon: 'color', tint: hex, cat: 'Color', text: t}) : this._services.toast(t))});
        this._services.tools = {
            ruler, ocr, color,
            entries: [
                {name: 'Screen ruler', iconName: ICON.ruler, words: ['ruler', 'measure'], run: () => { panels().collapse(); settled(() => ruler.start()); }},
                {name: 'Text capture (OCR)', iconName: ICON.ocr, words: ['ocr', 'text', 'capture'], run: () => { panels().collapse(); settled(() => ocr.start()); }},
                {name: 'Paste as', iconName: ICON.pasteAs, words: ['paste', 'json'], run: () => panels().openPaste()},
                {name: 'Clipboard', iconName: ICON.clipboard, words: ['clipboard', 'history', 'copied'], run: () => panels().openClipboard()},
                {name: 'Color picker', iconName: ICON.color, words: ['color', 'colour', 'picker', 'eyedropper', 'hex'], run: () => { panels().collapse(); settled(() => color.start()); }},
            ],
        };

        this._cues = new Cues({disposer: d, panels, feed: () => this._peeks?.feed ?? null, services: this._services});

        const feed = () => this._peeks?.feed ?? null;
        const feedAt = i => (i === -1 || i === Main.layoutManager.primaryIndex ? feed() : null);
        const recorder = new ScreencastSource({disposer: d, activities, onChange: changed, feed});
        this._services.recorder = recorder;
        new NotificationSource({disposer: d, feed, skip: n => recorder.takeSavedNotice(n), opening: app => this._services.opening(app)});
        new WorkspaceSource({disposer: d, feed});
        new OsdSource({disposer: d, feed: feedAt});
        let power = null;
        this._services.battery = new BatteryCountdown({disposer: d, activities, onChange: changed, feed, settings: this._settings,
            powerSaver: f => power.powerSaver(f)});
        power = new PowerSource({disposer: d, feed, countdown: this._services.battery});
        new NetworkSource({disposer: d, feed});
        new BluetoothSource({disposer: d, feed});
        new InputSource({disposer: d, feed});
        this._dndSource = new DndSource({disposer: d, feed});
        this._capsSource = new CapsSource({disposer: d, actor: global.stage, feed});

        // GNOME 51 also emits monitors-changed with an unchanged layout, and a rebuild drops an open panel
        d.connect(this._settings, 'changed::liquid-glass', () => this._buildPill());
        const look = () => setGlassLook(this._settings.get_int('glass-transparency') / 100, this._settings.get_int('glass-refraction') / 100);
        look();
        d.connect(this._settings, 'changed::glass-transparency', look);
        d.connect(this._settings, 'changed::glass-refraction', look);
        d.connect(St.Settings.get(), 'notify::high-contrast', () => this._buildPill());
        d.connect(Main.extensionManager, 'extension-state-changed', () => { if (otherGlass() !== this._otherGlass) this._buildPill(); });
        d.add(() => { this._shellGlass?.destroy(); this._shellGlass = null; });
        d.connect(Main.layoutManager, 'monitors-changed', () => { if (this._monitorKey() !== this._pillMonitor) this._buildPill(); });

        this._flight = new DesktopFlight({desktop: this._services.desktop, panels, pillRect: () => this._pillRect(), afterOverview: fn => this._afterOverview(fn),
            cardOpen: () => Boolean(this._peeks?.bubbles?.cardOpen),
            lamp: into => Boolean(this._lamp?.active) && (!into || this._settings.get_string('island-motion') === 'lamp')});
        d.add(() => this._flight.land());
        this._services.actions.showDesktop = () => this._flight.toggle();
        this._services.actions.restoreDesktop = (win, cells) => this._flight.restore(win, cells);
        const tool = t => () => { if (t.running) t.stop(); else settled(() => t.start()); };
        this._tools = new TopBarTools({disposer: d, settings: this._settings, desktopOn: () => Boolean(this._services.desktop?.active), run: {
            picker: tool(color), ruler: tool(ruler), ocr: tool(ocr),
            clipboard: () => this._afterOverview(() => panels().openClipboard()),
            desktop: () => this._flight.toggle(),
            screenshot: () => Main.screenshotUI.open().catch(e => console.warn(`guava-launcher: screenshot: ${e.message}`)),
        }});
        new WindowControls({disposer: d, settings: this._settings});
        this._ovQuery = new OverviewQuery({disposer: d, panels});
        new AppGridOff({disposer: d, toApps: () => this._ovQuery.toApps()});
        // A screenshot while a panel is open closes it at once and drops its grab, so the screenshot UI can open
        const shotUI = Main.screenshotUI, shotOpen = shotUI?.open;
        if (shotOpen) {
            shotUI.open = (...args) => {
                this._panels?.collapse();
                this._peeks?.bubbles?.closeCard();
                return shotOpen.apply(shotUI, args);
            };
            d.add(() => { delete shotUI.open; });
        }
        this._services.calendar = new CalendarLend({disposer: d});
        new Shortcuts({disposer: d, settings: this._settings, superTap: () => this._toggleSearch(), handlers: {
            'search-shortcut': () => this._toggleSearch(),
            'overview-shortcut': () => this._toggleOverview(),
            'desktop-shortcut': () => this._flight.toggle(),
            'paste-shortcut': () => this._afterOverview(() => this._panels?.openPaste()),
            'ocr-shortcut': () => { const t = this._services.tools.ocr; if (t.running) t.stop(); else t.start(); },
        }});

        this._buildPill();

        this._topBar = new TopBar({disposer: d, onMenuOpen: () => this._panels?.collapse()});
        this._barOverflow = new BarOverflow({disposer: d, settings: this._settings});
        new WindowFocus({disposer: d, settings: this._settings});
        this._physics = new WindowPhysics({disposer: d, settings: this._settings});
        this._lamp = new MagicLamp({disposer: d, above: () => Main.layoutManager.panelBox, target: () => {
            const r = this._pillRect(), m = Main.layoutManager.primaryMonitor;
            return {...r, y: Math.max(r.y, m.y + PILL.top)};
        }});
        new OverviewWindows({disposer: d});
        new ResizeMotion({disposer: d});
        new WindowEffects({disposer: d, settings: this._settings});
        this._windowSpaces = new WindowSpaces({disposer: d, settings: this._settings});
        this._barHide = new TopBarHide({disposer: d, settings: this._settings, follower: () => this._pill?.frame ?? null,
            holds: (x, y) => this._barOverflow.holds(x, y) || Boolean(Main.panel.menuManager?.activeMenu),
            onAway: (on, over) => { this._barAway = on; this._peeks?.setBarAway(on, over); }});
        this._barHide.islandOut = this._peeks?._visible ?? true;
        this._capsBadge = new CapsBadge({disposer: d, settings: this._settings});
        this._shake = new ShakeToFind({disposer: d, settings: this._settings});
    }

    /** GNOME 50 opens the overview after login; land on the desktop instead, or close the overview once startup is done. */
    _landOnDesktop() {
        const lm = Main.layoutManager;
        const ov = Main.overview;
        if (!lm._startingUp) { if (ov.visible && this._shellAge() < 10) ov.hide(); return; }
        ov.runStartupAnimation = async () => {
            lm.uiGroup.opacity = 0;
            await lm.uiGroup.easeAsync({opacity: 255, duration: 400, mode: Clutter.AnimationMode.EASE_OUT_QUAD}).catch(() => {});
        };
        const restore = () => { if (Object.hasOwn(ov, 'runStartupAnimation')) delete ov.runStartupAnimation; };
        this._d.add(restore);
        let id = lm.connect('startup-complete', () => {
            lm.disconnect(id);
            id = 0;
            restore();
            if (ov.visible) ov.hide();
        });
        this._d.add(() => { if (id) lm.disconnect(id); });
    }

    /** Seconds since the Shell process started (clock ticks from /proc/self/stat against /proc/uptime). */
    _shellAge() {
        try {
            const read = f => new TextDecoder().decode(GLib.file_get_contents(f)[1]);
            const stat = read('/proc/self/stat');
            const start = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19]) / 100;
            return Number(read('/proc/uptime').split(' ')[0]) - start;
        } catch {
            return Infinity;
        }
    }

    disable() {
        // Once: shutdown runs it, then GNOME's disable() would run it again on disposed objects
        if (this._disabled) return;
        this._disabled = true;
        if (this._ovHiddenId) { Main.overview.disconnect(this._ovHiddenId); this._ovHiddenId = 0; }
        this._panels?.destroy();
        this._panels = null;
        this._peeks?.destroy();
        this._peeks = null;
        this._rest?.destroy();
        this._rest = null;
        this._pill?.destroy();
        this._pill = null;
        this._services?.apps.destroy();
        this._services?.system?.destroy();
        this._services?.quickSettings.destroy();
        this._d.dispose();
        disposeCoverArt();
        closePictures();
    }

    _copyAlert(e, title = null) {
        const feed = this._peeks?.feed;
        if (!feed) return;
        const actions = [];
        if (e.kind === 'text') actions.push({label: 'Paste as', glyph: ICON.pasteAs, run: () => this._panels?.openPaste(e.text)});
        if (e.kind === 'image') actions.push({label: 'Extract text (OCR)', glyph: ICON.ocr, run: () => this._services.tools?.ocr.readFile(e.path, {remove: false})});
        actions.push({label: 'Clipboard', glyph: ICON.clipboard, run: () => this._panels?.openClipboard()});
        const d = describe(e);
        feed.copy({title: title ?? d.title, body: d.body, icon: e.kind === 'files' ? ICON.file : ICON.clipboard, thumb: e.kind === 'image' ? e.path : null, actions});
    }

    _pillRect() {
        // The resting island, whatever shape the pill has now (a closing card, a peek)
        const p = this._pill, m = Main.layoutManager.primaryMonitor, r = p?.rest ?? PILL.size.idle;
        if (!p?.hit?.mapped) return {x: m.x + m.width / 2 - r.w / 2, y: m.y + PILL.top, w: r.w, h: r.h};
        const [hx] = p.hit.get_transformed_position(), [hw] = p.hit.get_transformed_size(), [, fy] = p.frame.get_transformed_position();
        return {x: hx + hw / 2 - r.w / 2, y: fy + PILL.top, w: r.w, h: r.h};
    }

    _monitorKey() {
        const m = Main.layoutManager.primaryMonitor;
        return m ? [m.x, m.y, m.width, m.height, m.geometry_scale ?? 1, Main.layoutManager.primaryIndex].join(',') : '';
    }

    _buildPill() {
        this._pillMonitor = this._monitorKey();
        this._pillTop = setPillTop(Main.panel.get_preferred_height(-1)[1]);
        this._panels?.destroy();
        this._peeks?.destroy();
        this._rest?.destroy();
        this._pill?.destroy();
        // High contrast wants solid surfaces
        const on = this._settings.get_boolean('liquid-glass') && !St.Settings.get().high_contrast;
        // One material in both system styles (nothing to rebuild when it changes): what is behind is what differs
        const glass = on ? 'dark' : null;
        setInk(glass);
        // GNOME's own surfaces, unless a blur or glass extension draws them
        this._shellGlass?.destroy();
        this._otherGlass = otherGlass();
        this._shellGlass = glass && !this._otherGlass ? new ShellGlass() : null;
        this._pill = new PillSurface({glass});
        const desk = fn => () => this._afterOverview(fn);
        this._peeks = new PillEvents(this._pill, {dnd: this._dndSource?.on ?? false, services: this._services, onCard: () => this._syncCard(),
            onVisible: on => { if (this._barHide) this._barHide.islandOut = on; },
            onSearch: () => this._panels.openSearch(), onInbox: desk(() => this._panels.openCard('inbox')), onClipboard: desk(() => this._panels.openClipboard()),
            onMedia: desk(() => this._panels.openCard('mediaCard', {fromPill: this._peeks?.bubbles?.compactArt ?? null}))});
        this._peeks.followsBar = true;
        if (this._barAway) this._peeks.setBarAway(true);
        this._barHide?.sync();
        this._rest = new IslandRest(this._pill, {onTime: desk(() => this._panels.openCard('calendarCard'))});
        this._panels = new PillPanels(this._pill, {events: this._peeks, services: this._services, settings: this._settings});
        if (Main.overview.visible && !Main.layoutManager._startingUp) this._panels.setOverview(true);
        this._syncCard();
        this._capsSource?.push();
    }

    _syncCard() {
        this._peeks?.feed.cardOpen(Boolean(this._peeks?.panelOpen || this._peeks?.bubbles?.cardOpen));
    }

    _toggleSearch() {
        const p = this._panels;
        // The grab's own tap and Mutter's overlay-key can both report one tap
        const now = GLib.get_monotonic_time();
        if (now - (this._lastToggle ?? 0) < 100000) return;
        this._lastToggle = now;
        if (p.state === 'search') { p.openApps(); return; }
        if (p.state === 'apps') { p.collapse(); return; }
        p.openSearch();
    }

    _toggleOverview() {
        const now = GLib.get_monotonic_time();
        if (now - (this._lastOverview ?? 0) < 100000) return;
        this._lastOverview = now;
        const ov = Main.overview;
        if (ov.visible && ov._shown !== false) ov.hide();
        else ov.show();
    }

    _afterOverview(fn) {
        const ov = Main.overview;
        if (!ov.visible) { fn(); return; }
        if (this._ovHiddenId) ov.disconnect(this._ovHiddenId);
        this._ovHiddenId = ov.connect('hidden', () => { ov.disconnect(this._ovHiddenId); this._ovHiddenId = 0; fn(); });
        ov.hide();
    }
}
