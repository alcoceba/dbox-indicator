#!/usr/bin/env gjs -m
// SPDX-License-Identifier: GPL-3.0-or-later

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import System from 'system';

import {
    DropboxCancelledError,
    DropboxClient,
    DropboxSocketError,
} from '../lib/dropboxClient.js';
import {DropboxState, SocketErrorKind} from '../lib/statusParser.js';

const encoder = new TextEncoder();

let passed = 0;
let failed = 0;

function assertEqual(actual, expected, msg) {
    if (actual !== expected)
        throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

function assert(cond, msg) {
    if (!cond)
        throw new Error(msg);
}

class MockDropboxServer {
    constructor(socketPath, handler) {
        this._socketPath = socketPath;
        this._handler = handler;
        this._service = new Gio.SocketService();
        this._signalId = 0;
    }

    start() {
        const file = Gio.File.new_for_path(this._socketPath);
        try {
            file.delete(null);
        } catch {
            // File did not exist.
        }

        const addr = Gio.UnixSocketAddress.new(this._socketPath);
        this._service.add_address(addr, Gio.SocketType.STREAM, Gio.SocketProtocol.DEFAULT, null);
        this._signalId = this._service.connect('incoming', (_svc, connection) => {
            this._handleConnection(connection);
            return true;
        });
        this._service.start();
    }

    _handleConnection(connection) {
        const input = Gio.DataInputStream.new(connection.get_input_stream());
        input.set_newline_type(Gio.DataStreamNewlineType.LF);
        const lines = [];

        const readNext = () => {
            input.read_line_async(GLib.PRIORITY_DEFAULT, null, (src, res) => {
                let line;
                try {
                    [line] = src.read_line_finish_utf8(res);
                } catch {
                    return;
                }
                if (line === null)
                    return;
                if (line === 'done') {
                    const cmd = lines[0] ?? '';
                    const responseText = this._handler(cmd, lines.slice(1));
                    if (responseText === null) {
                        // Intentionally hang to simulate timeout.
                        this._hungConnection = connection;
                        return;
                    }
                    try {
                        const out = connection.get_output_stream();
                        out.write_bytes(new GLib.Bytes(encoder.encode(responseText)), null);
                        out.flush(null);
                        connection.close(null);
                    } catch {
                        // Client may have closed early.
                    }
                    return;
                }
                lines.push(line);
                readNext();
            });
        };

        readNext();
    }

    stop() {
        if (this._hungConnection) {
            try {
                this._hungConnection.close(null);
            } catch {
                // Ignore.
            }
            this._hungConnection = null;
        }
        if (this._signalId !== 0) {
            this._service.disconnect(this._signalId);
            this._signalId = 0;
        }
        this._service.stop();
        this._service.close();
        try {
            Gio.File.new_for_path(this._socketPath).delete(null);
        } catch {
            // Ignore.
        }
    }
}

function writeTextFile(path, text) {
    const file = Gio.File.new_for_path(path);
    file.replace_contents(
        encoder.encode(text),
        null,
        false,
        Gio.FileCreateFlags.REPLACE_DESTINATION,
        null
    );
}

function removeIfExists(path) {
    try {
        Gio.File.new_for_path(path).delete(null);
    } catch {
        // Ignore.
    }
}

async function runTests() {
    const tmpDir = GLib.dir_make_tmp('dbox-indicator-test-XXXXXX');
    const socketPath = GLib.build_filenamev([tmpDir, 'command_socket']);
    const infoJsonPath = GLib.build_filenamev([tmpDir, 'info.json']);

    const run = async (name, fn) => {
        try {
            await fn();
            passed++;
            print(`  PASS  ${name}`);
        } catch (err) {
            failed++;
            printerr(`  FAIL  ${name}: ${err.message}`);
        }
    };

    print('Running dropboxClient integration tests...');

    try {
        // 1. Up to date with info.json
        await run('reads Up to date status and info.json from mock socket', async () => {
            writeTextFile(infoJsonPath, JSON.stringify({
                personal: {path: '/home/test/Dropbox', host: 123, is_team: false, subscription_type: 'Basic'},
            }));
            const server = new MockDropboxServer(socketPath, cmd => {
                if (cmd === 'get_dropbox_status')
                    return 'ok\nstatus\tUp to date\ndone\n';
                return 'not ok\nUnexpected command\ndone\n';
            });
            server.start();
            try {
                const client = new DropboxClient({
                    dropboxDir: tmpDir,
                    commandSocketPath: socketPath,
                    infoJsonPath,
                    checkInstalled: () => true,
                });
                const snap = await client.getStatus();
                assertEqual(snap.state, DropboxState.CONNECTED, 'state');
                assertEqual(snap.title, 'Up to date', 'title');
                assertEqual(snap.accounts.length, 1, 'accounts');
                assertEqual(snap.accounts[0].path, '/home/test/Dropbox', 'account path');
            } finally {
                server.stop();
            }
        });

        // 2. Multi-line syncing response
        await run('reads multi-line syncing progress cleanly', async () => {
            const server = new MockDropboxServer(socketPath, () =>
                'ok\nstatus\tSyncing 5 files\tDownloading 2 files (2.1 MB/s)\ndone\n'
            );
            server.start();
            try {
                const client = new DropboxClient({
                    dropboxDir: tmpDir,
                    commandSocketPath: socketPath,
                    infoJsonPath,
                    checkInstalled: () => true,
                });
                const snap = await client.getStatus();
                assertEqual(snap.state, DropboxState.SYNCING, 'state');
                assertEqual(snap.details.length, 2, 'detail line count');
            } finally {
                server.stop();
            }
        });

        // 2b. Syncing status where the target file is marked unsyncable via icon_overlay_file_status
        await run('detects unsyncable file when get_dropbox_status reports syncing a quoted file', async () => {
            writeTextFile(infoJsonPath, JSON.stringify({
                personal: {path: '/home/test/Dropbox', host: 123, is_team: false, subscription_type: 'Basic'},
            }));
            const server = new MockDropboxServer(socketPath, (cmd, args) => {
                if (cmd === 'get_dropbox_status')
                    return 'ok\nstatus\tSyncing "development.tar.xz"\tUploading "development.tar.xz"...\ndone\n';
                if (cmd === 'icon_overlay_file_status') {
                    assert(args.includes('path\t/home/test/Dropbox/development.tar.xz'), 'checks file path');
                    return 'ok\nstatus\tunsyncable\ndone\n';
                }
                return 'not ok\nUnexpected command\ndone\n';
            });
            server.start();
            try {
                const client = new DropboxClient({
                    dropboxDir: tmpDir,
                    commandSocketPath: socketPath,
                    infoJsonPath,
                    checkInstalled: () => true,
                });
                const snap = await client.getStatus();
                assertEqual(snap.state, DropboxState.ERROR, 'state');
                assertEqual(snap.title, 'Sync error', 'title');
                assertEqual(snap.details[0], 'Can\'t sync "development.tar.xz"', 'unsyncable detail');
            } finally {
                server.stop();
            }
        });

        // 3. Unlinked daemon with needs_link URL
        await run('queries needs_link when info.json is missing and extracts link URL', async () => {
            removeIfExists(infoJsonPath);
            const server = new MockDropboxServer(socketPath, cmd => {
                if (cmd === 'get_dropbox_status')
                    return 'ok\nstatus\tWaiting to be linked to a Dropbox account...\ndone\n';
                if (cmd === 'needs_link')
                    return 'ok\nlink_url\thttps://www.dropbox.com/cli_link_nonce?nonce=xyz\ndone\n';
                return 'not ok\nUnknown\ndone\n';
            });
            server.start();
            try {
                const client = new DropboxClient({
                    dropboxDir: tmpDir,
                    commandSocketPath: socketPath,
                    infoJsonPath,
                    checkInstalled: () => true,
                });
                const snap = await client.getStatus();
                assertEqual(snap.state, DropboxState.NOT_CONFIGURED, 'state');
                assertEqual(snap.linkUrl, 'https://www.dropbox.com/cli_link_nonce?nonce=xyz', 'linkUrl');
            } finally {
                server.stop();
            }
        });

        // 4. Non-ok CommandError
        await run('classifies daemon CommandError as error', async () => {
            writeTextFile(infoJsonPath, JSON.stringify({personal: {path: '/home/test/Dropbox'}}));
            const server = new MockDropboxServer(socketPath, () =>
                'not ok\nSomething went wrong\ndone\n'
            );
            server.start();
            try {
                const client = new DropboxClient({
                    dropboxDir: tmpDir,
                    commandSocketPath: socketPath,
                    infoJsonPath,
                    checkInstalled: () => true,
                });
                const snap = await client.getStatus();
                assertEqual(snap.state, DropboxState.ERROR, 'state');
                assertEqual(snap.details[0], 'Something went wrong', 'error message');
            } finally {
                server.stop();
            }
        });

        // 5. Missing socket (daemon stopped)
        await run('classifies missing socket as disconnected when configured', async () => {
            removeIfExists(socketPath);
            writeTextFile(infoJsonPath, JSON.stringify({personal: {path: '/home/test/Dropbox'}}));
            const client = new DropboxClient({
                dropboxDir: tmpDir,
                commandSocketPath: socketPath,
                infoJsonPath,
                checkInstalled: () => true,
            });
            const snap = await client.getStatus();
            assertEqual(snap.state, DropboxState.DISCONNECTED, 'state');
        });

        // 6. Malformed response exceeding 20-line cap
        await run('rejects runaway response exceeding line limit', async () => {
            const manyLines = ['ok', ...Array.from({length: 25}, (_, i) => `k${i}\tv${i}`), 'done'].join('\n') + '\n';
            const server = new MockDropboxServer(socketPath, () => manyLines);
            server.start();
            try {
                const client = new DropboxClient({
                    dropboxDir: tmpDir,
                    commandSocketPath: socketPath,
                    infoJsonPath,
                    checkInstalled: () => true,
                });
                let caught = null;
                try {
                    await client.sendCommand('get_dropbox_status');
                } catch (err) {
                    caught = err;
                }
                assert(caught instanceof DropboxSocketError, 'should throw DropboxSocketError');
                assertEqual(caught.kind, SocketErrorKind.BAD_CONNECTION, 'error kind');
            } finally {
                server.stop();
            }
        });

        // 7. Hung daemon triggers timeout
        await run('times out cleanly when daemon hangs', async () => {
            const server = new MockDropboxServer(socketPath, () => null);
            server.start();
            try {
                const client = new DropboxClient({
                    dropboxDir: tmpDir,
                    commandSocketPath: socketPath,
                    infoJsonPath,
                    timeoutMs: 250,
                    checkInstalled: () => true,
                });
                const snap = await client.getStatus();
                assertEqual(snap.state, DropboxState.ERROR, 'state');
                assertEqual(snap.title, 'Not responding', 'title');
            } finally {
                server.stop();
            }
        });

        // 8. External cancellable aborts cleanly
        await run('aborts with DropboxCancelledError when external cancellable is cancelled', async () => {
            const server = new MockDropboxServer(socketPath, () => null);
            server.start();
            try {
                const client = new DropboxClient({
                    dropboxDir: tmpDir,
                    commandSocketPath: socketPath,
                    infoJsonPath,
                    timeoutMs: 5000,
                    checkInstalled: () => true,
                });
                const cancellable = new Gio.Cancellable();
                GLib.timeout_add(GLib.PRIORITY_DEFAULT, 80, () => {
                    cancellable.cancel();
                    return GLib.SOURCE_REMOVE;
                });

                let caught = null;
                try {
                    await client.getStatus(cancellable);
                } catch (err) {
                    caught = err;
                }
                assert(caught instanceof DropboxCancelledError, `expected DropboxCancelledError, got ${caught}`);
            } finally {
                server.stop();
            }
        });
    } finally {
        removeIfExists(socketPath);
        removeIfExists(infoJsonPath);
        removeIfExists(tmpDir);
    }

    print(`\ndropboxClient results: ${passed} passed, ${failed} failed`);
    return failed === 0 ? 0 : 1;
}

const loop = new GLib.MainLoop(null, false);
let exitCode = 1;
runTests()
    .then(code => {
        exitCode = code;
    })
    .catch(err => {
        printerr(`Unhandled test error: ${err}\n${err.stack ?? ''}`);
        exitCode = 1;
    })
    .finally(() => {
        loop.quit();
    });

loop.run();
System.exit(exitCode);
