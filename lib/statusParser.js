// SPDX-License-Identifier: GPL-3.0-or-later

export const DropboxState = Object.freeze({
    CONNECTED: 'connected',
    SYNCING: 'syncing',
    PAUSED: 'paused',
    CONNECTING: 'connecting',
    DISCONNECTED: 'disconnected',
    NOT_CONFIGURED: 'not_configured',
    NOT_INSTALLED: 'not_installed',
    ERROR: 'error',
});

export const SocketErrorKind = Object.freeze({
    COULDNT_CONNECT: 'couldnt_connect',
    TIMEOUT: 'timeout',
    BAD_CONNECTION: 'bad_connection',
    COMMAND_ERROR: 'command_error',
    UNKNOWN: 'unknown',
});

const UNLINKED_RE = /waiting to be linked|sign in|link this computer/i;
const ERROR_RE = /can't sync|cannot sync|unsyncable|\berror\b|failed|permission denied|out of space|account full|disk full/i;
const OFFLINE_RE = /can't connect|cannot connect|no internet|offline|disconnected/i;
const CONNECTING_RE = /^connecting\b/i;
const PAUSED_RE = /paused/i;
const SYNCING_RE = /syncing|indexing|uploading|downloading|starting|checking/i;
const CONNECTED_RE = /^up to date$|^idle$/i;
const QUOTED_FILENAME_RE = /"([^"\r\n]+)"/g;

/**
 * Extract unique quoted file or folder names from get_dropbox_status lines
 * (e.g. 'Syncing "development.tar.xz"' -> ['development.tar.xz']).
 *
 * @param {string[] | null | undefined} statusLines
 * @returns {string[]}
 */
export function extractSyncingNames(statusLines) {
    const names = [];
    const seen = new Set();
    for (const line of normalizeStatusLines(statusLines)) {
        for (const match of line.matchAll(QUOTED_FILENAME_RE)) {
            const name = match[1].trim();
            if (name && !seen.has(name)) {
                seen.add(name);
                names.push(name);
            }
        }
    }
    return names;
}

/**
 * Parse the contents of ~/.dropbox/info.json into normalized AccountInfo entries.
 *
 * @param {string | null | undefined} rawJson
 * @returns {Array<{type: string, label: string, path: string, subscriptionType: string | null}>}
 */
export function parseInfoJson(rawJson) {
    if (!rawJson || typeof rawJson !== 'string')
        return [];

    let parsed;
    try {
        parsed = JSON.parse(rawJson);
    } catch {
        return [];
    }

    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
        return [];

    const accounts = [];
    for (const [key, value] of Object.entries(parsed)) {
        if (!value || typeof value !== 'object')
            continue;
        const path = typeof value.path === 'string' ? value.path.trim() : '';
        if (!path)
            continue;

        accounts.push({
            type: key,
            label: formatAccountLabel(key),
            path,
            subscriptionType: typeof value.subscription_type === 'string'
                ? value.subscription_type
                : null,
        });
    }

    // Keep Personal first when both Personal and Business exist.
    accounts.sort((a, b) => {
        if (a.type === 'personal' && b.type !== 'personal')
            return -1;
        if (b.type === 'personal' && a.type !== 'personal')
            return 1;
        return a.type.localeCompare(b.type);
    });

    return accounts;
}

/**
 * Format an account key (e.g. "personal", "business") into a title-cased label.
 *
 * @param {string} key
 * @returns {string}
 */
export function formatAccountLabel(key) {
    if (!key)
        return 'Dropbox';
    return key.charAt(0).toUpperCase() + key.slice(1).toLowerCase();
}

/**
 * Clean raw status lines returned by get_dropbox_status.
 *
 * @param {string[] | null | undefined} lines
 * @returns {string[]}
 */
export function normalizeStatusLines(lines) {
    if (!Array.isArray(lines))
        return [];
    return lines
        .map(line => (typeof line === 'string' ? line.trim() : ''))
        .filter(line => line.length > 0);
}

/**
 * Classify a raw Dropbox probe into a normalized StatusSnapshot.
 *
 * @param {{
 *   installed: boolean,
 *   accounts?: Array<{type: string, label: string, path: string, subscriptionType?: string | null}>,
 *   socketError?: {kind: string, message?: string} | null,
 *   statusLines?: string[],
 *   unsyncableFiles?: string[],
 *   linkUrl?: string | null,
 *   updatedAt?: number,
 * }} probe
 */
export function classifyStatus(probe) {
    const installed = Boolean(probe?.installed);
    const accounts = Array.isArray(probe?.accounts) ? probe.accounts : [];
    const socketError = probe?.socketError ?? null;
    const statusLines = normalizeStatusLines(probe?.statusLines);
    const unsyncableFiles = normalizeStatusLines(probe?.unsyncableFiles);
    const linkUrl = typeof probe?.linkUrl === 'string' && probe.linkUrl.trim().length > 0
        ? probe.linkUrl.trim()
        : null;
    const updatedAt = typeof probe?.updatedAt === 'number' ? probe.updatedAt : Date.now();

    const makeSnapshot = (state, title, details = []) => ({
        state,
        title,
        details,
        accounts,
        linkUrl,
        rawStatus: statusLines,
        updatedAt,
    });

    // 1. Not installed (no daemon binary / CLI and socket unreachable)
    if (!installed && socketError !== null) {
        return makeSnapshot(
            DropboxState.NOT_INSTALLED,
            'Not installed',
            ['Dropbox client was not found on this system.']
        );
    }

    // 2. Socket / communication errors
    if (socketError !== null) {
        if (socketError.kind === SocketErrorKind.COULDNT_CONNECT) {
            if (accounts.length === 0) {
                return makeSnapshot(
                    DropboxState.NOT_CONFIGURED,
                    'Not configured',
                    ['Dropbox is not running and no linked account was found.']
                );
            }
            return makeSnapshot(
                DropboxState.DISCONNECTED,
                'Disconnected',
                ['Dropbox daemon is not running.']
            );
        }

        if (socketError.kind === SocketErrorKind.TIMEOUT) {
            return makeSnapshot(
                DropboxState.ERROR,
                'Not responding',
                ['Dropbox daemon timed out while checking status.']
            );
        }

        const errMsg = socketError.message && socketError.message.trim().length > 0
            ? socketError.message.trim()
            : 'Could not communicate with Dropbox daemon.';
        return makeSnapshot(DropboxState.ERROR, 'Error', [errMsg]);
    }

    const joined = statusLines.join('\n');

    // 3. Unlinked / not configured while daemon is running
    if (linkUrl !== null || UNLINKED_RE.test(joined)) {
        const details = statusLines.length > 0
            ? statusLines
            : ['Dropbox account is not linked yet.'];
        return makeSnapshot(DropboxState.NOT_CONFIGURED, 'Not configured', details);
    }

    // 4. Empty status list means daemon is idle
    if (statusLines.length === 0 && unsyncableFiles.length === 0) {
        if (accounts.length === 0) {
            return makeSnapshot(
                DropboxState.NOT_CONFIGURED,
                'Not configured',
                ['No linked Dropbox account was found.']
            );
        }
        return makeSnapshot(DropboxState.CONNECTED, 'Up to date', ['Idle']);
    }

    // 5. Pattern matching on daemon status text (ordered by priority)
    if (unsyncableFiles.length > 0) {
        const unsyncableDetails = unsyncableFiles.map(name => `Can't sync "${name}"`);
        return makeSnapshot(
            DropboxState.ERROR,
            'Sync error',
            [...unsyncableDetails, ...statusLines]
        );
    }

    if (ERROR_RE.test(joined))
        return makeSnapshot(DropboxState.ERROR, 'Sync error', statusLines);

    if (OFFLINE_RE.test(joined))
        return makeSnapshot(DropboxState.DISCONNECTED, 'Disconnected', statusLines);

    if (CONNECTING_RE.test(joined))
        return makeSnapshot(DropboxState.CONNECTING, 'Connecting…', statusLines);

    if (PAUSED_RE.test(joined))
        return makeSnapshot(DropboxState.PAUSED, 'Syncing paused', statusLines);

    if (SYNCING_RE.test(joined))
        return makeSnapshot(DropboxState.SYNCING, 'Syncing…', statusLines);

    if (statusLines.every(line => CONNECTED_RE.test(line)))
        return makeSnapshot(DropboxState.CONNECTED, 'Up to date', []);

    // 6. Graceful fallback for unrecognized / localized status messages
    if (accounts.length > 0) {
        return makeSnapshot(
            DropboxState.CONNECTED,
            statusLines[0],
            statusLines.slice(1)
        );
    }

    return makeSnapshot(
        DropboxState.NOT_CONFIGURED,
        statusLines[0],
        statusLines.slice(1)
    );
}

/**
 * Determine whether the current state warrants faster polling.
 *
 * @param {string} state
 * @returns {boolean}
 */
export function isActiveState(state) {
    return state === DropboxState.SYNCING || state === DropboxState.CONNECTING;
}
