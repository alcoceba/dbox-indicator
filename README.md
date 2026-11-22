# DBox Indicator

A lightweight, native GNOME Shell extension that shows the live status of the official Dropbox Linux daemon directly in the GNOME top bar — no AppIndicator or legacy system tray extension required.

Tested on **Fedora Linux 45 (Workstation Edition)** with **GNOME Shell 51**.

## Features

- **Native GNOME top-bar indicator** pairing a full-size symbolic Dropbox icon with a tiny side-by-side Adwaita status icon and vivid GNOME-style pill highlights (optional — can be disabled in **Preferences**):
  - **Connected (`Up to date`)** — clean single Dropbox icon; flashes a vivid green pill with checkmark for `4s` right after syncing finishes
  - **Syncing (`Syncing…` / `Indexing` / `Uploading` / `Downloading`)** — vivid orange pill with tiny refresh icon
  - **Paused (`Syncing paused`)** — tiny pause icon (slightly dimmed)
  - **Connecting / Disconnected** — tiny refresh / unavailable icon (dimmed)
  - **Not configured / Not installed** — tiny `?` icon (dimmed)
  - **Error / Not responding** — tiny warning icon with a vivid red pill highlight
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
