# DBox Indicator

A lightweight, native GNOME Shell extension that shows the live status of the official Dropbox Linux daemon directly in the GNOME top bar — no AppIndicator or legacy system tray extension required.

Tested on **Fedora Linux 45 (Workstation Edition)** with **GNOME Shell 51**.

## Icon States

| Top Bar | State | Description |
| :---: | :--- | :--- |
| <img src="docs/screenshots/state-connected.png" alt="Connected" width="76" height="32"> | **Connected** (`Up to date`) | Clean single Dropbox icon when idle and synced |
| <img src="docs/screenshots/state-synced.png" alt="Just synced" width="76" height="32"> | **Just synced** (`4s` flash) | Vivid green pill with checkmark briefly shown right after syncing finishes |
| <img src="docs/screenshots/state-syncing.png" alt="Syncing" width="76" height="32"> | **Syncing** | Vivid orange pill with refresh icon while indexing, uploading, or downloading |
| <img src="docs/screenshots/state-paused.png" alt="Paused" width="76" height="32"> | **Paused** | Dropbox icon with pause symbol (`Syncing paused`) |
| <img src="docs/screenshots/state-connecting.png" alt="Connecting" width="76" height="32"> | **Connecting** | Dropbox icon with refresh symbol while connecting to Dropbox |
| <img src="docs/screenshots/state-disconnected.png" alt="Disconnected" width="76" height="32"> | **Disconnected** | Dropbox icon with unavailable symbol when offline or daemon is stopped |
| <img src="docs/screenshots/state-not-configured.png" alt="Not configured or not installed" width="76" height="32"> | **Not configured / Not installed** | Dropbox icon with `?` symbol when unlinked or Dropbox is not installed |
| <img src="docs/screenshots/state-error.png" alt="Error" width="76" height="32"> | **Error** | Vivid red pill with warning symbol on sync errors or unresponsive daemon |

> Colored status pills can be toggled on or off live in **Preferences** (`Use status colors`).

## Features

- **Native GNOME top-bar indicator:** Pairs a full-size symbolic Dropbox icon with a side-by-side Adwaita status icon and vivid GNOME-style pill highlights (optional — can be disabled in **Preferences**).
- **Preferences (`Use status colors`):** Toggle pill colors on/off live from GNOME Extensions preferences (`gnome-extensions prefs dbox-indicator@alcoceba.github.io`).
- **Read-only status popover:** Displays live sync details, error messages or setup hints, account type & local folder path (from `~/.dropbox/info.json`), last-updated timestamp, and an in-place **Refresh** button.
- **Lightweight & non-blocking:** Talks asynchronously over `~/.dropbox/command_socket` via `Gio.SocketClient` (no Python subprocess polling) and reacts immediately to daemon start/stop/config changes via `Gio.FileMonitor`.

## Requirements

- GNOME Shell 51 (`gjs` 1.90+)
- Official Dropbox Linux client (`dropbox` / `~/.dropbox-dist/dropboxd`)

## Installation

```bash
git clone https://github.com/alcoceba/dbox-indicator.git
cd dbox-indicator
make install
make enable
```

> **Wayland note:** On GNOME Wayland, newly installed extensions are discovered after logging out and logging back in (or immediately in a nested GNOME Shell 51 window via `make visual-test`, which requires `mutter-devkit`). Once discovered, `make enable` activates it immediately.

## Uninstall

```bash
make disable
make uninstall
```

## Development & Testing

Run the automated GJS test suite (state parser + mock Unix socket tests):

```bash
make test
```

Launch a nested GNOME Shell 51 window with the extension installed and enabled (no logout needed; uses `mutter-devkit`, bundled with `mutter` on Fedora 45):

```bash
make visual-test
```

Watch GNOME Shell logs for extension output:

```bash
make logs
```

See [SPEC.md](SPEC.md) for the technical specification and [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines.

## License

Licensed under the **GNU General Public License v3.0 or later** (`GPL-3.0-or-later`). See [LICENSE](LICENSE) for the full text.

## Trademark Disclaimer

DBox Indicator is an independent open-source project and is not affiliated with, endorsed by, or sponsored by Dropbox, Inc. Dropbox and the Dropbox logo are trademarks of Dropbox, Inc.
