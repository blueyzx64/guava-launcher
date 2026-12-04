<p align="center"><img src="assets/logo/guava-launcher-icon.svg" width="128" alt="Guava Launcher logo: a bitten guava"></p>

# Guava Launcher

A Dynamic Island inspired launcher for GNOME's top bar: search, apps, cards and live events grow out of it, with some other quality
improvements around the bar and windows.

Supports **GNOME 50 and 51**. Tested on Fedora 44.

<img src="images/desktop.png" alt="The island at rest in GNOME's top bar">

<img src="images/search.png" alt="The search open out of the island, with apps and GNOME Settings results">

<img src="images/notifications.png" alt="The notifications and calendar card, opened from the time on the island">

## Features
- **Island**: search, All apps, a calendar card, and live activities (media, timer, downloads, recording).
- **Events**: notifications, volume, brightness, charging, network and more show on the island.
- **Top bar**: hides over windows, shortcut buttons, window controls.
- **Windows**: new windows open centred as a square (or filling the screen), a window asking for attention comes to the screen you are on, drag an app out of search to a screen edge to open it tiled, minimise into the island, fullscreen windows on their own workspace, throw to tile (experimental).
- **Extras**: shake to find the pointer, a Caps Lock badge, ruler, colour picker, text capture, Paste as, clipboard history.

Everything can be switched in the extension's preferences.

## Recommended
- [Orbit global menu](https://github.com/Unmade760/orbit-global-menu): the focused app's menus in the top bar. Guava Launcher keeps the bar's
  middle clear for the island and puts menus that do not fit behind an arrow.
- [Dash to Dock](https://github.com/micheleg/dash-to-dock): a dock for launching and switching apps.

## Install
```sh
make install   # then log out and back in
```

## Licence
GPL-3.0-or-later. See [LICENSE](LICENSE) and [CREDITS.md](CREDITS.md).
