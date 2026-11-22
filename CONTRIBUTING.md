# Contributing to DBox Indicator

Thank you for your interest in contributing to **DBox Indicator**!

Please read our [Code of Conduct](CODE_OF_CONDUCT.md) and [Technical Specification](SPEC.md) before opening an issue or pull request.

---

## Development Setup

### Prerequisites
- Fedora Linux 45 / GNOME Shell 51 (or a compatible GNOME Shell environment with `gjs` 1.90+)
- `make` and `gnome-extensions` CLI (`gnome-shell` package)
- Official Dropbox Linux client (optional for unit/mock tests; needed for live testing)

### Common Commands

```bash
# Run unit tests and mock AF_UNIX socket integration tests
make test

# Build extension bundle (.shell-extension.zip)
make pack

# Pack and install into ~/.local/share/gnome-shell/extensions/
make install

# Enable / disable extension
make enable
make disable

# Tail GNOME Shell logs filtered for this extension
make logs

# Pack, install, and launch a nested GNOME Shell 51 devkit window (requires mutter-devkit)
make visual-test
```

### Testing in a Nested Wayland Session (GNOME Shell 51 Devkit)

To test UI, icon, and stylesheet changes safely without logging out of your main desktop session, run `make visual-test` (alias: `make devkit`). On Fedora 45, `/usr/libexec/mutter-devkit` is bundled with `mutter` (otherwise install `mutter-devkit`):

```bash
make visual-test
```

---

## Architecture & Coding Guidelines

This project follows the [`extensions.gnome.org` review guidelines](https://gjs.guide/extensions/review-guidelines/review-guidelines.html). All contributions must adhere to these rules:

1. **No blocking I/O on the GNOME Shell main thread**
   - Use async `Gio` APIs (`connect_async`, `read_line_async`, `load_contents_async`, etc.).
   - Do not spawn `/usr/bin/dropbox` or Python subprocesses for status polling.
2. **No global prototype mutation**
   - Do not call `Gio._promisify(...)` on global `Gio` prototypes; keep Promise wrappers local to the module.
3. **Strict lifecycle teardown in `disable()`**
   - Cancel any active `Gio.Cancellable`.
   - Remove all `GLib.Source` timeouts and set their IDs to `0`.
   - Disconnect signals and cancel `Gio.FileMonitor`.
   - Destroy UI actors and null references so screen lock/unlock cycles never leak memory or timers.
4. **Modern GNOME Shell 51+ APIs**
   - Use standard ES modules (`import` / `export`).
   - Use `orientation: Clutter.Orientation.VERTICAL` (not deprecated `vertical: true`) on `St.BoxLayout`.
5. **Symbolic icon hygiene**
   - Icons under `icons/` must remain `16x16` monochrome `*-symbolic.svg` files using filled paths (`fill="#2e3436"`) so `St.Icon` recolors them properly for both light and dark themes.
6. **Keep `lib/statusParser.js` pure**
   - No `gi://` imports or I/O in `lib/statusParser.js` so state classification remains fast and exhaustively unit-testable.
7. **License headers**
   - Include `// SPDX-License-Identifier: GPL-3.0-or-later` (or CSS equivalent) at the top of source files.

---

## Submitting Changes

1. Fork the repository and create a descriptive branch (`git checkout -b fix/sync-progress-parsing`).
2. Keep pull requests focused and aligned with the scope in [SPEC.md](SPEC.md). For larger feature proposals (e.g. preferences, notifications, or daemon control actions), open an issue first to discuss design trade-offs.
3. Add or update tests in `tests/` for any parsing or socket behavior change.
4. Verify before opening a PR:
   - `make test` passes with zero failures.
   - `make pack` succeeds cleanly without including dev/test files.
   - Enabling and disabling the extension emits zero errors or deprecation warnings in `make logs`.

---

## Reporting Bugs

When opening an issue, please include:
- OS and GNOME Shell version (`gnome-shell --version`)
- Official Dropbox client version (`cat ~/.dropbox-dist/VERSION` if installed)
- Output of `dropbox status` (redacting any private paths or account info)
- Relevant output from `make logs`
