// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {DropboxCancelledError, DropboxClient} from './lib/dropboxClient.js';
import {DropboxState, isActiveState} from './lib/statusParser.js';
import {DBoxIndicator} from './ui/indicator.js';

const ACTIVE_POLL_SECONDS = 2;
const STEADY_POLL_SECONDS = 5;
const SYNCED_FLASH_SECONDS = 4;
const FILE_EVENT_DEBOUNCE_MS = 300;
const MONITORED_FILES = new Set(['command_socket', 'info.json', 'dropbox.pid']);

export default class DBoxIndicatorExtension extends Extension {
    enable() {
        this._enabled = true;
        this._cancellable = new Gio.Cancellable();
        this._client = new DropboxClient();

        this._settings = this.getSettings();
        this._useStatusColors = this._settings.get_boolean('use-status-colors');
        this._settingsSignalId = this._settings.connect('changed::use-status-colors', () => {
            if (!this._enabled || !this._settings)
                return;
            this._useStatusColors = this._settings.get_boolean('use-status-colors');
            this._renderCurrentSnapshot();
        });

        this._pollTimerId = 0;
        this._debounceTimerId = 0;
        this._flashTimerId = 0;
        this._flashKind = null;
        this._fileMonitor = null;
        this._fileMonitorSignalId = 0;

        this._inFlight = false;
        this._pendingRefresh = false;
        this._lastState = null;
        this._lastSnapshot = null;

        this._indicator = new DBoxIndicator(this.dir, () => {
            this._triggerRefresh(true);
        });
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, 'right');

        this._setupFileMonitor();
        this._triggerRefresh(false);
    }

    disable() {
        this._enabled = false;

        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }

        if (this._settings && this._settingsSignalId !== 0) {
            this._settings.disconnect(this._settingsSignalId);
            this._settingsSignalId = 0;
        }
        this._settings = null;

        if (this._pollTimerId !== 0) {
            GLib.Source.remove(this._pollTimerId);
            this._pollTimerId = 0;
        }

        if (this._debounceTimerId !== 0) {
            GLib.Source.remove(this._debounceTimerId);
            this._debounceTimerId = 0;
        }

        this._clearFlash();
        this._teardownFileMonitor();

        if (this._indicator) {
            this._indicator.destroy();
            this._indicator = null;
        }

        this._client = null;
        this._lastState = null;
        this._lastSnapshot = null;
        this._inFlight = false;
        this._pendingRefresh = false;
    }

    _clearFlash() {
        if (this._flashTimerId !== 0) {
            GLib.Source.remove(this._flashTimerId);
            this._flashTimerId = 0;
        }
        this._flashKind = null;
    }

    _startFlash(kind, durationSeconds) {
        this._clearFlash();
        if (!this._enabled)
            return;

        this._flashKind = kind;
        this._flashTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            durationSeconds,
            () => {
                this._flashTimerId = 0;
                this._flashKind = null;
                this._renderCurrentSnapshot();
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _updateFlashForTransition(prevState, nextState) {
        if (nextState === DropboxState.SYNCING) {
            this._clearFlash();
            return;
        }

        if (nextState === DropboxState.CONNECTED && prevState === DropboxState.SYNCING) {
            this._startFlash('synced', SYNCED_FLASH_SECONDS);
            return;
        }

        if (this._flashKind === 'synced' && nextState !== DropboxState.CONNECTED)
            this._clearFlash();
    }

    _getVisualOptions(state) {
        const showSyncedBadge = state === DropboxState.CONNECTED && this._flashKind === 'synced';
        let pillTone = null;

        if (this._useStatusColors) {
            if (state === DropboxState.SYNCING)
                pillTone = 'syncing';
            else if (showSyncedBadge)
                pillTone = 'synced';
            else if (state === DropboxState.ERROR)
                pillTone = 'error';
        }

        return {pillTone, showSyncedBadge};
    }

    _renderCurrentSnapshot() {
        if (!this._enabled || !this._indicator || !this._lastSnapshot)
            return;
        this._indicator.updateSnapshot(
            this._lastSnapshot,
            this._getVisualOptions(this._lastSnapshot.state)
        );
    }

    _setupFileMonitor() {
        if (this._fileMonitor || !this._enabled || !this._client)
            return;

        const dirPath = this._client.dropboxDir;
        if (!GLib.file_test(dirPath, GLib.FileTest.IS_DIR))
            return;

        try {
            const dirFile = Gio.File.new_for_path(dirPath);
            this._fileMonitor = dirFile.monitor_directory(
                Gio.FileMonitorFlags.NONE,
                this._cancellable
            );
            this._fileMonitorSignalId = this._fileMonitor.connect(
                'changed',
                (_monitor, file, _otherFile, eventType) => {
                    if (!this._enabled)
                        return;

                    const relevantEvent =
                        eventType === Gio.FileMonitorEvent.CREATED ||
                        eventType === Gio.FileMonitorEvent.DELETED ||
                        eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT;
                    if (!relevantEvent)
                        return;

                    const name = file?.get_basename?.();
                    if (!name || !MONITORED_FILES.has(name))
                        return;

                    this._scheduleDebouncedRefresh();
                }
            );
        } catch (err) {
            console.warn(`[dbox-indicator] Failed to monitor ${dirPath}: ${err.message}`);
            this._teardownFileMonitor();
        }
    }

    _teardownFileMonitor() {
        if (!this._fileMonitor)
            return;

        if (this._fileMonitorSignalId !== 0) {
            this._fileMonitor.disconnect(this._fileMonitorSignalId);
            this._fileMonitorSignalId = 0;
        }
        try {
            this._fileMonitor.cancel();
        } catch {
            // Ignore cleanup errors.
        }
        this._fileMonitor = null;
    }

    _scheduleDebouncedRefresh() {
        if (!this._enabled)
            return;

        if (this._debounceTimerId !== 0) {
            GLib.Source.remove(this._debounceTimerId);
            this._debounceTimerId = 0;
        }

        this._debounceTimerId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            FILE_EVENT_DEBOUNCE_MS,
            () => {
                this._debounceTimerId = 0;
                this._triggerRefresh(false);
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _scheduleNextPoll() {
        if (!this._enabled)
            return;

        if (this._pollTimerId !== 0) {
            GLib.Source.remove(this._pollTimerId);
            this._pollTimerId = 0;
        }

        const intervalSeconds = isActiveState(this._lastState)
            ? ACTIVE_POLL_SECONDS
            : STEADY_POLL_SECONDS;

        this._pollTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            intervalSeconds,
            () => {
                this._pollTimerId = 0;
                this._triggerRefresh(false);
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    _triggerRefresh(isManual) {
        if (!this._enabled || !this._client || !this._indicator)
            return;

        // Attach file monitor if ~/.dropbox was created after enable().
        if (!this._fileMonitor)
            this._setupFileMonitor();

        if (this._inFlight) {
            this._pendingRefresh = true;
            return;
        }

        this._runPoll(isManual);
    }

    async _runPoll(isManual) {
        this._inFlight = true;
        this._pendingRefresh = false;

        if (isManual)
            this._indicator?.setRefreshing(true);

        try {
            const snapshot = await this._client.getStatus(this._cancellable);
            if (!this._enabled || !this._indicator)
                return;

            const prevState = this._lastState;
            this._lastState = snapshot.state;
            this._lastSnapshot = snapshot;
            this._updateFlashForTransition(prevState, snapshot.state);
            this._renderCurrentSnapshot();
        } catch (err) {
            if (err instanceof DropboxCancelledError || !this._enabled)
                return;

            console.error(`[dbox-indicator] Unexpected poll error: ${err.message}`);
            const prevState = this._lastState;
            this._lastState = DropboxState.ERROR;
            this._lastSnapshot = {
                state: DropboxState.ERROR,
                title: 'Error',
                details: [err.message || 'Unexpected error while checking Dropbox status.'],
                accounts: [],
                linkUrl: null,
                rawStatus: [],
                updatedAt: Date.now(),
            };
            this._updateFlashForTransition(prevState, DropboxState.ERROR);
            this._renderCurrentSnapshot();
        } finally {
            this._inFlight = false;
            if (this._enabled) {
                this._indicator?.setRefreshing(false);
                if (this._pendingRefresh) {
                    this._pendingRefresh = false;
                    this._runPoll(false);
                } else {
                    this._scheduleNextPoll();
                }
            }
        }
    }
}
