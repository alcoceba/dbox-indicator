# DBox Indicator

A lightweight, native GNOME Shell extension that shows the live status of the official Dropbox Linux daemon directly in the GNOME top bar — no AppIndicator or legacy system tray extension required.

Tested on **Fedora Linux 45 (Workstation Edition)** with **GNOME Shell 51**.

## Features

- **Native GNOME top-bar indicator** using monochrome symbolic SVG icons (`*-symbolic.svg`) that automatically adapt to light and dark GNOME Shell themes.
- **Clear state visibility:**
  - **Connected (`Up to date`)** — checkmark badge
  - **Syncing (`Syncing…` / `Indexing` / `Uploading` / `Downloading`)** — circular sync arrows badge
  - **Paused (`Syncing paused`)** — pause bars badge (slightly dimmed)
  - **Connecting / Disconnected** — offline `×` badge (dimmed)
  - **Not configured / Not installed** — `?` badge (dimmed)
  - **Error / Not responding** — `!` badge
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

> **Wayland note:** On GNOME Wayland, newly installed extensions are discovered after logging out and logging back in (or in a nested test session via `dbus-run-session -- gnome-shell --nested --wayland`). Once discovered, `make enable` activates it immediately.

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

Watch GNOME Shell logs for extension output:

```bash
make logs
```

See [SPEC.md](SPEC.md) for the technical specification and [CONTRIBUTING.md](CONTRIBUTING.md) for contribution guidelines.

## License

Licensed under the **GNU General Public License v3.0 or later** (`GPL-3.0-or-later`). See [LICENSE](LICENSE) for the full text.

## Trademark Disclaimer

DBox Indicator is an independent open-source project and is not affiliated with, endorsed by, or sponsored by Dropbox, Inc. Dropbox and the Dropbox logo are trademarks of Dropbox, Inc.
