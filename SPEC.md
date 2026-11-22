# DBox Indicator — Technical Specification

**Version:** 1.0  
**UUID:** `dbox-indicator@alcoceba.github.io`  
**Target Platform:** Fedora Linux 45 / GNOME Shell 51 (GJS / ESM)  
**Backend:** Official Dropbox Linux Daemon (`~/.dropbox/command_socket`)

---

## 1. Overview

**DBox Indicator** (`dbox-indicator`) is a lightweight, native GNOME Shell extension that displays the live status of the official Dropbox Linux daemon directly in the GNOME top bar.

Fedora Workstation ships vanilla GNOME without a legacy system tray / AppIndicator host. Rather than requiring a third-party tray-bridge extension (and dealing with Dropbox's Qt tray quirks), this extension communicates directly with the local Dropbox daemon over its Unix domain socket and renders native GNOME symbolic icons and a read-only status popover.

### 1.1 Goals (v1)
- Always-visible native top-bar indicator in GNOME Shell's right status area.
- Full-size GNOME symbolic Dropbox icon (`icons/dbox-symbolic.svg`) paired side-by-side with a tiny native Adwaita symbolic status icon (`0.727em` / ~`11px`).
- Optional status pill colors (enabled by default, configurable in Preferences via GSettings): vivid orange while syncing, vivid green briefly (`4s`) after syncing finishes, and vivid red on errors.
- Clear distinction between all operational states: **Connected (Up to date)**, **Syncing**, **Paused**, **Connecting**, **Disconnected (Stopped/Offline)**, **Not Configured (Unlinked)**, **Not Installed**, and **Error**.
- Read-only dropdown menu displaying live status details (sync progress, error text, account type, Dropbox folder path, last update time) plus a manual **Refresh** action.
- Zero external dependencies beyond standard Fedora 45 / GNOME Shell 51 runtime libraries (`GLib`, `Gio`, `St`, `GObject`, `Clutter`, `Pango`, `Adw`).
- Zero blocking I/O and zero subprocess spawning during normal status polling.
- Strict lifecycle hygiene compliant with `extensions.gnome.org` review guidelines.

### 1.2 Non-Goals (v1)
- Daemon control actions (Start / Stop / Pause / Resume / Selective Sync / Bandwidth Limits).
- Opening folders, browsers, or launching external applications from the menu.
- Desktop notifications on state transitions.
- Support for alternative Dropbox clients (`maestral`, `rclone`).
- Support for non-GNOME desktops (KDE, Waybar, XFCE, macOS, Windows).

---

## 2. Target Environment & Runtime Constraints

| Component | Baseline |
|---|---|
| Operating System | Fedora Linux 45 (Workstation Edition) |
| Desktop Environment | GNOME Shell 51.x (`shell-version: ["51"]`) |
| Runtime | GJS 1.90+ (ES Modules — GNOME 45+ Extension API) |
| Dropbox Client | Official Linux client (`nautilus-dropbox` / `~/.dropbox-dist/dropboxd`) |

### Extension Metadata (`metadata.json`)
- **UUID:** `dbox-indicator@alcoceba.github.io`
- **Name:** `DBox Indicator`
- **URL:** `https://github.com/alcoceba/dbox-indicator`
- **Shell Version:** `["51"]`

### Performance & Safety Constraints
- **No main-thread blocking:** All socket and file I/O MUST use asynchronous `Gio` APIs (`Gio.SocketClient.connect_async`, `Gio.DataInputStream.read_line_async`, `Gio.File.load_contents_async`).
- **No global prototype mutation:** Must NOT call `Gio._promisify` on global `Gio` prototypes; wrap async callbacks locally.
- **No polling subprocesses:** Must NOT spawn `/usr/bin/dropbox` or Python on poll ticks.
- **Bounded memory & time:** Every socket request MUST enforce a timeout (`2500 ms`) and a hard line limit (`20` response lines, matching the official CLI).

---

## 3. Dropbox Integration Contract

### 3.1 Local Filesystem Probes

All paths resolve relative to `GLib.get_home_dir()`:

| Path | Purpose | Read Behavior |
|---|---|---|
| `~/.dropbox-dist/dropboxd` | Primary daemon binary check | Existence check (`GLib.file_test`) |
| `dropbox` in `$PATH` (e.g. `/usr/bin/dropbox`) | Fallback installation check | `GLib.find_program_in_path('dropbox')` |
| `~/.dropbox/info.json` | Account configuration check & metadata | Async file read + JSON parse |
| `~/.dropbox/command_socket` | Official daemon control/status AF_UNIX socket | Async `Gio.SocketClient` stream connection |
| `~/.dropbox/dropbox.pid` | Monitored by `Gio.FileMonitor` for start/stop events | Not relied upon alone for liveness (socket is authoritative) |

#### `~/.dropbox/info.json` Schema
```json
{
  "personal": {
    "path": "/home/user/Dropbox",
    "host": 123456789,
    "is_team": false,
    "subscription_type": "Basic"
  },
  "business": {
    "path": "/home/user/Dropbox (Acme)",
    "host": 987654321,
    "is_team": true,
    "subscription_type": "Business"
  }
}
```
- Either `personal`, `business`, or both keys may be present.
- Missing file → account is considered unconfigured unless the daemon explicitly reports otherwise.
- Malformed or unreadable JSON → treated safely as unconfigured/unknown without throwing unhandled exceptions.

### 3.2 Unix Domain Socket Protocol (`~/.dropbox/command_socket`)

Protocol matches `/usr/bin/dropbox` (`DropboxCommand`):

1. **Connect:** `AF_UNIX`, `SOCK_STREAM` to `~/.dropbox/command_socket`.
2. **Send Request:**
   ```text
   <command_name>\n
   [<arg_key>\t<arg_val>[\t<arg_val2>...]\n]
   done\n
   ```
   Flush stream after writing.
3. **Read Response:**
   - Read first line (`\n`-delimited):
     - If `null` (EOF) → `BadConnectionError` (daemon stopped mid-request).
     - If `"ok"` → read up to `20` lines until `"done"`:
       - Each line is split by `\t`: `result[parts[0]] = parts.slice(1)`.
       - If 20 lines are read without `"done"` → `BadConnectionError`.
     - Otherwise (error header) → read up to `20` lines until `"done"` and return `CommandError(lines.join('\n'))`.
4. **Close:** Always close input/output streams and socket connection in `finally`.

#### Commands Used

| Command | Arguments | Expected `ok` Payload | When Called |
|---|---|---|---|
| `get_dropbox_status` | *(none)* | `{ status: string[] }` | Every poll when daemon socket is reachable |
| `icon_overlay_file_status` | `{ path: string }` | `{ status: string[] }` | When `get_dropbox_status` names a quoted file (e.g. `Syncing "foo"`), checks whether the daemon marked it `unsyncable` |
| `needs_link` | *(none)* | `{ link_url?: string[] }` | Only when `info.json` is missing/empty OR status indicates linking is required |

#### Socket Error Taxonomy

| Condition | Classification |
|---|---|
| `ENOENT` / `ECONNREFUSED` (`G_IO_ERROR_NOT_FOUND`, `G_IO_ERROR_CONNECTION_REFUSED`) | `couldnt_connect` (daemon not running) |
| Timeout (`2500 ms` exceeded) | `timeout` (daemon unresponsive) |
| Unexpected EOF / broken pipe / reset | `bad_connection` (daemon stopped or crashed) |
| Non-`ok` response from daemon | `command_error` |
| External `Gio.Cancellable` cancelled (extension disabled) | `DropboxCancelledError` (silently aborted; no UI update) |

---

## 4. State Machine Specification (`lib/statusParser.js`)

`statusParser.js` MUST be a pure, side-effect-free module so it can be exhaustively unit-tested outside GNOME Shell.

### 4.1 Canonical States

```ts
type DropboxState =
  | 'connected'
  | 'syncing'
  | 'paused'
  | 'connecting'
  | 'disconnected'
  | 'not_configured'
  | 'not_installed'
  | 'error';
```

### 4.2 Output Model

```ts
interface AccountInfo {
  type: 'personal' | 'business' | string;
  label: string;              // e.g. "Personal", "Business"
  path: string;
  subscriptionType: string | null;
}

interface StatusSnapshot {
  state: DropboxState;
  title: string;              // Short human-readable status (e.g. "Up to date", "Syncing…")
  details: string[];          // Multi-line details for dropdown (sync progress, error, hint)
  accounts: AccountInfo[];    // Parsed from info.json (empty if unconfigured)
  linkUrl: string | null;     // Present if needs_link returned a URL
  rawStatus: string[];        // Raw lines returned by get_dropbox_status
  updatedAt: number;          // Epoch ms (Date.now())
}
```

### 4.3 Deterministic Evaluation Order

1. **Not Installed:** `!installed` and `socketError !== null` → `not_installed`.
2. **Socket Errors (`socketError !== null`):**
   - `couldnt_connect` + `accounts.length === 0` → `not_configured`
   - `couldnt_connect` + `accounts.length > 0` → `disconnected`
   - `timeout` → `error` (`Not responding`)
   - `bad_connection` / `command_error` / `unknown` → `error`
3. **Unlinked / Not Configured (daemon running):** `linkUrl` present or status matches `/waiting to be linked|sign in|link this computer/i` → `not_configured`.
4. **Empty Status (Idle):** `statusLines.length === 0` → `not_configured` if `accounts.length === 0`, else `connected` (`Idle`).
5. **Status Line Pattern Matching** (case-insensitive against joined `statusLines`):
   1. Error patterns → `error`
   2. Offline / disconnected patterns → `disconnected`
   3. Connecting patterns → `connecting`
   4. Paused patterns → `paused`
   5. Syncing / indexing / uploading / downloading / starting patterns → `syncing`
   6. `Up to date` / `Idle` → `connected`
   7. Unrecognized / localized fallback → `connected` (if configured) or `not_configured`, preserving raw daemon text in `title` / `details`.

---

## 5. Polling, File Monitoring & Lifecycle

- **Adaptive polling:** `2s` while `syncing` or `connecting`; `5s` for steady states. Timer reschedules only after a poll completes.
- **`Gio.FileMonitor` on `~/.dropbox`:** Debounced (`300 ms`) refresh on `CREATED`, `DELETED`, or `CHANGES_DONE_HINT` for `command_socket`, `info.json`, or `dropbox.pid`.
- **Single-flight guard:** Overlapping triggers set `_pendingRefresh = true` and coalesce into one follow-up poll.
- **Strict teardown on `disable()`:** Cancel `_cancellable`, remove all `GLib.Source` timers, disconnect & cancel `_fileMonitor`, destroy `_indicator`, and null all references.

---

## 6. UI / UX Specification

### 6.1 Top-Bar Indicator (`ui/indicator.js`)
- `DBoxIndicator extends PanelMenu.Button` placed in `Main.panel.addToStatusArea(uuid, indicator, 0, 'right')`.
- Always visible regardless of state.
- Contains an `St.BoxLayout` (`spacing: 0.25em`) with:
  - Left: full-size `16x16` (`1.091em`) symbolic Dropbox icon (`icons/dbox-symbolic.svg`).
  - Right: tiny (`0.727em` / ~`11px`) native Adwaita symbolic status icon (`St.Icon`), hidden during steady `connected` state so the top bar stays clean and minimal.

### 6.2 State Icons, Pill Colors & Preferences (`prefs.js` / GSettings)

GSettings schema `org.gnome.shell.extensions.dbox-indicator` exposes `use-status-colors` (boolean, default `true`), toggled live via `prefs.js` (`Adw.SwitchRow`):

| State | Side Status Icon (Adwaita, tiny `0.727em`) | Pill Color (when enabled) | Opacity (neutral) |
|---|---|---|---|
| `connected` (steady) | *(hidden)* | Neutral | `1.0` |
| `connected` (just synced, `4s`) | `object-select-symbolic` | Vivid green (`#2ec27e`) | `1.0` |
| `syncing` | `view-refresh-symbolic` | Vivid orange (`#ff7800`) | `1.0` |
| `paused` | `media-playback-pause-symbolic` | Neutral | `0.75` |
| `connecting` | `view-refresh-symbolic` | Neutral | `0.55` |
| `disconnected` | `action-unavailable-symbolic` | Neutral | `0.55` |
| `not_configured` / `not_installed` | `dialog-question-symbolic` | Neutral | `0.55` |
| `error` | `dialog-warning-symbolic` | Vivid red (`#e01b24`) | `1.0` |

### 6.3 Dropdown Menu Layout (Read-Only + Refresh)

```text
┌──────────────────────────────────────────────┐
│ [icon]  Dropbox — Syncing…                   │  ← Non-reactive header
│         Syncing 12 files (1.4 MB/s, 30s)     │  ← Live detail lines (hidden when empty)
├──────────────────────────────────────────────┤
│ Account   Personal (Basic)                   │  ← Shown when info.json has account(s)
│ Folder    ~/Dropbox                          │  ← Home prefix shortened to ~
├──────────────────────────────────────────────┤
│ [↻] Refresh                    Updated 11:28 │  ← Clickable Refresh (stays open) + timestamp
└──────────────────────────────────────────────┘
```

---

## 7. Project Structure & Verification

```text
dbox-indicator/
├── AGENTS.md                             # Guardrails for AI coding agents
├── CODE_OF_CONDUCT.md                    # Contributor Covenant v2.1
├── CONTRIBUTING.md                       # Contribution & review guidelines
├── LICENSE                               # GNU GPL v3.0
├── Makefile                              # test, pack, install, uninstall, enable, disable, logs
├── README.md                             # User documentation
├── SPEC.md                               # This specification
├── metadata.json                         # GNOME Shell 51 extension manifest
├── extension.js                          # Extension entry point & lifecycle controller
├── prefs.js                              # Libadwaita preferences (Use status colors)
├── stylesheet.css                        # Top-bar pill styling & popup typography
├── schemas/
│   └── org.gnome.shell.extensions.dbox-indicator.gschema.xml
├── lib/
│   ├── dropboxClient.js                  # Async AF_UNIX socket client & filesystem probes
│   └── statusParser.js                   # Pure state classifier
├── ui/
│   └── indicator.js                      # PanelMenu.Button & read-only PopupMenu
├── icons/
│   └── dbox-symbolic.svg                 # Full-size 16x16 symbolic Dropbox mark
└── tests/
    ├── test_status_parser.js             # Unit tests for all states & edge cases
    └── test_dropbox_client.js            # Mock AF_UNIX socket integration tests
```

### Acceptance Criteria
1. `make test` passes all unit and mock-socket tests (`gjs -m`).
2. `make pack` produces a clean `dbox-indicator@alcoceba.github.io.shell-extension.zip` containing only runtime files.
3. Enabling/disabling on GNOME Shell 51 emits zero errors or deprecation warnings in `journalctl /usr/bin/gnome-shell`.
4. Symbolic icons recolor properly under both light and dark GNOME Shell themes.
5. Starting, stopping, or syncing Dropbox updates the indicator automatically; clicking **Refresh** updates in place.
