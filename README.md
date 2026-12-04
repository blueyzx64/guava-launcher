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
- **Windows**: new windows open centred (at the app's own size, as a square, or filling the screen), a window asking for attention comes to the workspace and screen you are on, minimise into the island, fullscreen windows on their own workspace, throw to tile (experimental).
- **Apps in search**: drag an app onto the left or right half of the screen to open it tiled there; right-click it to copy its uninstall command (dnf or rpm-ostree, Flatpak, AppImage) for a terminal.
- **Extras**: shake to find the pointer, a Caps Lock badge, ruler, colour picker, text capture, Paste as, clipboard history.

Everything can be switched in the extension's preferences.

## Settings
| Page | Setting | Default |
|---|---|---|
| Island | Super opens search | On |
| Island | Drag an app to tile it: drop an app from search or All apps on either half of a screen; dropping on the top bar, Escape, Super, a screenshot or another shortcut cancels | On |
| Island | Copy Uninstall Command in the app's right-click menu | On |
| Island | Shortcuts: search (none, Super does it), overview `Super+Space`, Paste as `Super+Shift+V`, show desktop `Super+D`, text capture `Super+Shift+T` | |
| Windows | New window size: App's own size, Square (70 % of the screen height), or Fill the screen; always centred | App's own size |
| Windows | Windows asking for attention come to your workspace and screen | On |
| Windows | Show desktop: magic lamp, or fly into the hidden-windows card | Magic lamp |
| Windows | Throw to tile (experimental) | On |
| Windows | Maximised windows get their own workspace | On |
| Windows | Window controls in the top bar: always, maximised windows only, never | Never |
| Windows | Window controls side | Right |
| Top bar | Hide when a window touches it | Off |
| Top bar | Items that do not fit: drawer under the arrow, or page by page | Drawer |
| Top bar | Tool buttons: colour picker, ruler, text capture, clipboard, show desktop, screenshot | All on |
| Pointer and keyboard | Shake to find the pointer | On |
| Pointer and keyboard | Caps Lock at the text cursor | Off |

With **Fill the screen** and **Maximised windows get their own workspace** both on, each new window opens on a workspace of its own.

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
