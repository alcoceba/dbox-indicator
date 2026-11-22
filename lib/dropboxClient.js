// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    SocketErrorKind,
    classifyStatus,
    extractSyncingNames,
    normalizeStatusLines,
    parseInfoJson,
} from './statusParser.js';

const DEFAULT_TIMEOUT_MS = 2500;
const MAX_RESPONSE_LINES = 20;
const UNLINKED_HINT_RE = /waiting to be linked|sign in|link this computer/i;

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8');

export class DropboxSocketError extends Error {
    constructor(kind, message) {
        super(message);
        this.name = 'DropboxSocketError';
        this.kind = kind;
    }
}

export class DropboxCancelledError extends Error {
    constructor() {
        super('Operation cancelled');
        this.name = 'DropboxCancelledError';
    }
}

function connectUnixAsync(client, socketPath, cancellable) {
    return new Promise((resolve, reject) => {
        const address = Gio.UnixSocketAddress.new(socketPath);
        client.connect_async(address, cancellable, (source, res) => {
            try {
                resolve(source.connect_finish(res));
            } catch (err) {
                reject(err);
            }
        });
    });
}

function writeFullyAsync(outputStream, text, cancellable) {
    const encoded = textEncoder.encode(text);
    return (async () => {
        let offset = 0;
        while (offset < encoded.length) {
            const slice = offset === 0 ? encoded : encoded.subarray(offset);
            const written = await new Promise((resolve, reject) => {
                outputStream.write_bytes_async(
                    new GLib.Bytes(slice),
                    GLib.PRIORITY_DEFAULT,
                    cancellable,
                    (source, res) => {
                        try {
                            resolve(source.write_bytes_finish(res));
                        } catch (err) {
                            reject(err);
                        }
                    }
                );
            });
            if (written <= 0)
                throw new DropboxSocketError(SocketErrorKind.BAD_CONNECTION, 'Short write to Dropbox socket.');
            offset += written;
        }
    })();
}

function flushAsync(outputStream, cancellable) {
    return new Promise((resolve, reject) => {
        outputStream.flush_async(GLib.PRIORITY_DEFAULT, cancellable, (source, res) => {
            try {
                resolve(source.flush_finish(res));
            } catch (err) {
                reject(err);
            }
        });
    });
}

function readLineUtf8Async(dataInputStream, cancellable) {
    return new Promise((resolve, reject) => {
        dataInputStream.read_line_async(GLib.PRIORITY_DEFAULT, cancellable, (source, res) => {
            try {
                const [line] = source.read_line_finish_utf8(res);
                resolve(line);
            } catch (err) {
                reject(err);
            }
        });
    });
}

function closeStreamAsync(stream) {
    return new Promise(resolve => {
        try {
            stream.close_async(GLib.PRIORITY_DEFAULT, null, (source, res) => {
                try {
                    source.close_finish(res);
                } catch {
                    // Ignore errors during cleanup close.
                }
                resolve();
            });
        } catch {
            resolve();
        }
    });
}

function loadFileUtf8Async(filePath, cancellable) {
    return new Promise((resolve, reject) => {
        const file = Gio.File.new_for_path(filePath);
        file.load_contents_async(cancellable, (source, res) => {
            try {
                const [, contents] = source.load_contents_finish(res);
                resolve(textDecoder.decode(contents));
            } catch (err) {
                reject(err);
            }
        });
    });
}

function isGioError(err, code) {
    return Boolean(err && typeof err.matches === 'function' && err.matches(Gio.IOErrorEnum, code));
}

function formatCommandPayload(name, args = {}) {
    const lines = [name];
    for (const [key, value] of Object.entries(args)) {
        if (Array.isArray(value))
            lines.push([key, ...value].join('\t'));
        else
            lines.push(`${key}\t${String(value)}`);
    }
    lines.push('done');
    return `${lines.join('\n')}\n`;
}

export class DropboxClient {
    /**
     * @param {{
     *   homeDir?: string,
     *   dropboxDir?: string,
     *   dropboxDistDir?: string,
     *   commandSocketPath?: string,
     *   infoJsonPath?: string,
     *   timeoutMs?: number,
     *   checkInstalled?: () => boolean,
     * }} [options]
     */
    constructor(options = {}) {
        const homeDir = options.homeDir ?? GLib.get_home_dir();
        this._dropboxDir = options.dropboxDir ?? GLib.build_filenamev([homeDir, '.dropbox']);
        this._dropboxDistDir = options.dropboxDistDir ?? GLib.build_filenamev([homeDir, '.dropbox-dist']);
        this._commandSocketPath = options.commandSocketPath
            ?? GLib.build_filenamev([this._dropboxDir, 'command_socket']);
        this._infoJsonPath = options.infoJsonPath
            ?? GLib.build_filenamev([this._dropboxDir, 'info.json']);
        this._timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        this._checkInstalled = options.checkInstalled ?? null;
    }

    get dropboxDir() {
        return this._dropboxDir;
    }

    /**
     * Check whether the official Dropbox client or daemon appears installed.
     *
     * @returns {boolean}
     */
    isInstalled() {
        if (this._checkInstalled)
            return Boolean(this._checkInstalled());

        const daemonPath = GLib.build_filenamev([this._dropboxDistDir, 'dropboxd']);
        if (GLib.file_test(daemonPath, GLib.FileTest.EXISTS))
            return true;

        return GLib.find_program_in_path('dropbox') !== null;
    }

    /**
     * Asynchronously load and parse ~/.dropbox/info.json.
     *
     * @param {Gio.Cancellable | null} [cancellable]
     * @returns {Promise<Array>}
     */
    async readAccounts(cancellable = null) {
        try {
            const raw = await loadFileUtf8Async(this._infoJsonPath, cancellable);
            return parseInfoJson(raw);
        } catch (err) {
            if (isGioError(err, Gio.IOErrorEnum.CANCELLED))
                throw new DropboxCancelledError();
            return [];
        }
    }

    /**
     * Execute a single request against ~/.dropbox/command_socket.
     *
     * @param {string} commandName
     * @param {Record<string, string | string[]>} [args]
     * @param {Gio.Cancellable | null} [externalCancellable]
     * @returns {Promise<Record<string, string[]>>}
     */
    async sendCommand(commandName, args = {}, externalCancellable = null) {
        if (externalCancellable?.is_cancelled())
            throw new DropboxCancelledError();

        const reqCancellable = new Gio.Cancellable();
        let timedOut = false;
        let timeoutId = 0;
        let cancelSignalId = 0;

        if (externalCancellable) {
            cancelSignalId = externalCancellable.connect(() => {
                reqCancellable.cancel();
            });
        }

        timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, this._timeoutMs, () => {
            timedOut = true;
            reqCancellable.cancel();
            timeoutId = 0;
            return GLib.SOURCE_REMOVE;
        });

        let connection = null;
        let dataInput = null;

        try {
            const client = new Gio.SocketClient();
            client.set_timeout(Math.ceil(this._timeoutMs / 1000));

            connection = await connectUnixAsync(client, this._commandSocketPath, reqCancellable);

            const outputStream = connection.get_output_stream();
            const payload = formatCommandPayload(commandName, args);
            await writeFullyAsync(outputStream, payload, reqCancellable);
            await flushAsync(outputStream, reqCancellable);

            dataInput = Gio.DataInputStream.new(connection.get_input_stream());
            dataInput.set_newline_type(Gio.DataStreamNewlineType.LF);

            const header = await readLineUtf8Async(dataInput, reqCancellable);
            if (header === null) {
                throw new DropboxSocketError(
                    SocketErrorKind.BAD_CONNECTION,
                    'Dropbox daemon closed the connection unexpectedly.'
                );
            }

            if (header === 'ok') {
                const result = {};
                let gotDone = false;
                for (let i = 0; i < MAX_RESPONSE_LINES; i++) {
                    const line = await readLineUtf8Async(dataInput, reqCancellable);
                    if (line === null) {
                        throw new DropboxSocketError(
                            SocketErrorKind.BAD_CONNECTION,
                            'Dropbox daemon stopped while sending response.'
                        );
                    }
                    if (line === 'done') {
                        gotDone = true;
                        break;
                    }
                    const parts = line.split('\t');
                    result[parts[0]] = parts.slice(1);
                }

                if (!gotDone) {
                    throw new DropboxSocketError(
                        SocketErrorKind.BAD_CONNECTION,
                        'Malformed response from Dropbox daemon (exceeded line limit).'
                    );
                }
                return result;
            }

            const problems = [];
            let gotDone = false;
            for (let i = 0; i < MAX_RESPONSE_LINES; i++) {
                const line = await readLineUtf8Async(dataInput, reqCancellable);
                if (line === null)
                    break;
                if (line === 'done') {
                    gotDone = true;
                    break;
                }
                problems.push(line);
            }

            if (!gotDone && problems.length === 0)
                problems.push(header || 'Dropbox daemon returned an error.');

            throw new DropboxSocketError(
                SocketErrorKind.COMMAND_ERROR,
                problems.join('\n') || header
            );
        } catch (err) {
            if (err instanceof DropboxSocketError || err instanceof DropboxCancelledError)
                throw err;

            if (externalCancellable?.is_cancelled())
                throw new DropboxCancelledError();

            if (timedOut || isGioError(err, Gio.IOErrorEnum.TIMED_OUT)) {
                throw new DropboxSocketError(
                    SocketErrorKind.TIMEOUT,
                    'Dropbox daemon timed out while checking status.'
                );
            }

            if (isGioError(err, Gio.IOErrorEnum.CANCELLED))
                throw new DropboxCancelledError();

            if (
                isGioError(err, Gio.IOErrorEnum.NOT_FOUND) ||
                isGioError(err, Gio.IOErrorEnum.CONNECTION_REFUSED)
            ) {
                throw new DropboxSocketError(
                    SocketErrorKind.COULDNT_CONNECT,
                    'Dropbox daemon is not running.'
                );
            }

            if (
                isGioError(err, Gio.IOErrorEnum.BROKEN_PIPE) ||
                isGioError(err, Gio.IOErrorEnum.CONNECTION_CLOSED) ||
                isGioError(err, Gio.IOErrorEnum.CLOSED)
            ) {
                throw new DropboxSocketError(
                    SocketErrorKind.BAD_CONNECTION,
                    'Connection to Dropbox daemon was lost.'
                );
            }

            throw new DropboxSocketError(
                SocketErrorKind.UNKNOWN,
                err?.message ? String(err.message) : 'Unexpected error communicating with Dropbox.'
            );
        } finally {
            if (timeoutId !== 0) {
                GLib.Source.remove(timeoutId);
                timeoutId = 0;
            }
            if (externalCancellable && cancelSignalId !== 0) {
                externalCancellable.disconnect(cancelSignalId);
                cancelSignalId = 0;
            }
            if (dataInput)
                await closeStreamAsync(dataInput);
            if (connection)
                await closeStreamAsync(connection);
        }
    }

    /**
     * Check whether any quoted filenames mentioned in get_dropbox_status
     * are actually marked 'unsyncable' by the daemon.
     *
     * @param {string[]} statusLines
     * @param {Array<{path: string}>} accounts
     * @param {Gio.Cancellable | null} [cancellable]
     * @returns {Promise<string[]>}
     */
    async _findUnsyncableFiles(statusLines, accounts, cancellable = null) {
        const names = extractSyncingNames(statusLines);
        if (names.length === 0 || !Array.isArray(accounts) || accounts.length === 0)
            return [];

        const unsyncable = [];
        for (const name of names) {
            for (const account of accounts) {
                if (!account?.path)
                    continue;
                const candidatePath = GLib.build_filenamev([account.path, name]);
                try {
                    const resp = await this.sendCommand(
                        'icon_overlay_file_status',
                        {path: candidatePath},
                        cancellable
                    );
                    const statuses = normalizeStatusLines(resp.status);
                    if (statuses.some(s => s.toLowerCase() === 'unsyncable')) {
                        unsyncable.push(name);
                        break;
                    }
                } catch (err) {
                    if (err instanceof DropboxCancelledError)
                        throw err;
                    // Ignore if command or path is unavailable.
                }
            }
        }
        return unsyncable;
    }

    /**
     * Collect full Dropbox status and return a normalized StatusSnapshot.
     *
     * @param {Gio.Cancellable | null} [cancellable]
     * @returns {Promise<object>}
     */
    async getStatus(cancellable = null) {
        const installed = this.isInstalled();
        const accounts = await this.readAccounts(cancellable);

        let statusLines = [];
        let unsyncableFiles = [];
        let socketError = null;
        let linkUrl = null;

        try {
            const response = await this.sendCommand('get_dropbox_status', {}, cancellable);
            if (!Object.prototype.hasOwnProperty.call(response, 'status')) {
                socketError = {
                    kind: SocketErrorKind.BAD_CONNECTION,
                    message: 'Dropbox daemon returned an incomplete status response.',
                };
            } else {
                statusLines = normalizeStatusLines(response.status);
            }
        } catch (err) {
            if (err instanceof DropboxCancelledError)
                throw err;
            socketError = {
                kind: err instanceof DropboxSocketError ? err.kind : SocketErrorKind.UNKNOWN,
                message: err?.message ?? 'Could not communicate with Dropbox daemon.',
            };
        }

        if (socketError === null && statusLines.length > 0 && accounts.length > 0)
            unsyncableFiles = await this._findUnsyncableFiles(statusLines, accounts, cancellable);

        const shouldCheckLink = socketError === null && (
            accounts.length === 0 ||
            statusLines.length === 0 ||
            UNLINKED_HINT_RE.test(statusLines.join('\n'))
        );

        if (shouldCheckLink) {
            try {
                const linkResp = await this.sendCommand('needs_link', {}, cancellable);
                const urls = normalizeStatusLines(linkResp.link_url);
                if (urls.length > 0)
                    linkUrl = urls[0];
            } catch (err) {
                if (err instanceof DropboxCancelledError)
                    throw err;
                // needs_link may return CommandError when not applicable; ignore gracefully.
            }
        }

        return classifyStatus({
            installed,
            accounts,
            socketError,
            statusLines,
            unsyncableFiles,
            linkUrl,
            updatedAt: Date.now(),
        });
    }
}
