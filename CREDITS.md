# Credits

Code adapted from these GNOME Shell extensions (all GPL-compatible with GPL-3.0-or-later). Each adapted file names its source at the top.

| Project | Licence | Used for |
|---|---|---|
| [Kiwi is not Apple](https://github.com/kem-a/kiwi-kemma) @ bd22e7b | GPL-3.0-or-later | `src/ui/windowMotion.js`: a fullscreen window on its own workspace and back (Move Window to New Workspace: its delays, the slowed slide with the window held still, new windows sent off a fullscreen workspace); `src/model/gtkCss.js`, `src/ui/windowControls.js`: the managed block in the user's gtk.css and the rules that slide maximised windows' buttons out (apps/gtkThemeManager.js, css/hide-titlebar{3,4}.css) |
| [Compiz-alike magic lamp effect](https://github.com/hermes83/compiz-alike-magic-lamp-effect) @ 69f0a5a | GPL-3.0-or-later | `src/ui/magicLamp.js`: taking over GNOME's minimise and unminimise effects with a DeformEffect and completing them when the motion ends; `src/model/genie.js`: its two-part timing (the geometry is ours) |
| [Hide Top Bar](https://gitlab.gnome.org/tuxor1337/hidetopbar) @ 835f343 | GPL-3.0-or-later | `src/ui/topBarHide.js`: the top bar's strut given up, unredirect off while it shows over a covering window |

Icons: most `guava-*-symbolic.svg` files in `src/ui/icons` are from GNOME's
[icon development kit](https://gitlab.gnome.org/Teams/Design/icon-development-kit) (CC0), with strokes turned into filled paths.

Emoji names: `src/model/emojiData.js` is generated from Unicode's emoji-test.txt (Unicode License v3).
