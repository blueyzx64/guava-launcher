<p align="center"><img src="assets/logo/guava-launcher-icon.svg" width="128" alt="Guava Launcher logo: a bitten guava"></p>

# Guava Launcher

A Dynamic Island inspired launcher for GNOME's top bar: search, apps, cards and live events grow out of it, with some other quality
improvements around the bar and windows.

Supports **GNOME 50 and 51**. Tested on Fedora 44.

<img src="images/desktop.png" alt="The island at rest in GNOME's top bar">

<img src="images/search.png" alt="The search open out of the island, with apps and GNOME Settings results">

<img src="images/notifications.png" alt="The notifications and calendar card, opened from the time on the island">

<img src="images/tiling.png" alt="Calculator dragged out of the search over the left half of the screen, the tile guide showing where it will open beside Text Editor">

## Features
- **Island**: search, All apps, a calendar card, and live activities (media, timer, downloads, recording).
- **Events**: notifications, volume, brightness, charging, network and more show on the island.
- **Top bar**: hides over windows, shortcut buttons, window controls.
- **Windows**: new windows open centred (at the app's own size, as a square, or filling the screen), a window asking for attention comes to the workspace and screen you are on, minimise into the island, fullscreen windows on their own workspace, throw to tile (experimental).
- **Apps in search**: drag an app onto the left or right half of the screen to open it tiled there, or onto the middle to open it full-screen on a new workspace; right-click it to copy its uninstall command (dnf or rpm-ostree, Flatpak, AppImage) for a terminal.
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
