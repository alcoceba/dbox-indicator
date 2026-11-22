# AGENTS.md

Guidance for AI coding agents working in `dbox-indicator`.

## Project Overview

- **What this is:** A native GNOME Shell 51 extension (GJS / ESM) displaying the live status of the official Dropbox Linux daemon (`~/.dropbox/command_socket` + `~/.dropbox/info.json`) in the GNOME top bar.
- **UUID:** `dbox-indicator@alcoceba.github.io`
- **License:** `GPL-3.0-or-later`
- **Source of truth:** Read [SPEC.md](SPEC.md) before changing behavior, states, or UI scope.

## Architecture Map

- `extension.js` — `DBoxIndicatorExtension` lifecycle (`enable`/`disable`), GSettings (`use-status-colors`), adaptive polling (`2s` active / `5s` steady), transient synced/error pill flash timers, `Gio.FileMonitor` on `~/.dropbox`, single-flight concurrency guard.
- `prefs.js` — Libadwaita `ExtensionPreferences` (`use-status-colors` toggle).
- `schemas/org.gnome.shell.extensions.dbox-indicator.gschema.xml` — GSettings schema compiled during `make pack`.
- `lib/dropboxClient.js` — Async `AF_UNIX` client (`Gio.SocketClient`) speaking the `~/.dropbox/command_socket` line protocol (`get_dropbox_status`, `needs_link`) plus async `~/.dropbox/info.json` loader.
- `lib/statusParser.js` — Pure, side-effect-free state classifier (`classifyStatus`, `parseInfoJson`, `DropboxState`). **Must not import `gi://` modules.**
- `ui/indicator.js` — `DBoxIndicator` (`PanelMenu.Button`), side-by-side full-size `dbox-symbolic.svg` + Adwaita status icon, colored status pill classes, read-only `PopupMenu` + in-place `RefreshMenuItem`.
- `icons/dbox-symbolic.svg` — `16x16` monochrome symbolic SVG.
- `tests/` — Standalone GJS ESM tests (`gjs -m`).

## Hard Rules (GNOME Shell 51 & EGO Review Compliance)

1. **Never block the main thread:** Use async `Gio` methods only. Never spawn `dropbox` / Python subprocesses for polling.
2. **Never call `Gio._promisify`:** Do not mutate global `Gio` prototypes shared with GNOME Shell and other extensions; use local Promise wrappers like those in `lib/dropboxClient.js`.
3. **Strict `disable()` cleanup:** Every `Gio.Cancellable`, `GLib.Source` timeout ID, `Gio.FileMonitor`, signal handler, and UI actor created in `enable()` must be cancelled/removed/disconnected/destroyed and nulled in `disable()`.
4. **GNOME 51 APIs:** Use `orientation: Clutter.Orientation.VERTICAL` (never `vertical: true`) on `St.BoxLayout`. Always pass an explicit, unique `GTypeName` (prefixed `DBoxIndicator*`) to `GObject.registerClass` to prevent collisions across extensions. Use `read_line_async` + `read_line_finish_utf8` on `Gio.DataInputStream` (GJS does not expose `read_line_utf8_async`).
5. **Symbolic SVGs:** Keep `icons/dbox-symbolic.svg` strictly `16x16` monochrome filled paths (`fill="#2e3436"`), no embedded color classes.
6. **Respect v1 boundaries:** Do not add daemon start/stop controls or desktop notifications unless explicitly requested.

## Verification Checklist

Run after every change:

```bash
make test          # Must pass all parser + mock AF_UNIX socket tests
make pack          # Must produce clean bundle (no tests/ or docs/)
make clean
```

If modifying `icons/*.svg`, validate XML well-formedness. If modifying `extension.js` or `ui/indicator.js`, verify zero errors/deprecation warnings via `make logs` in GNOME Shell 51.
