#!/usr/bin/env gjs -m
// SPDX-License-Identifier: GPL-3.0-or-later

import {
    DropboxState,
    SocketErrorKind,
    classifyStatus,
    extractSyncingNames,
    isActiveState,
    parseInfoJson,
} from '../lib/statusParser.js';

let passed = 0;
let failed = 0;

function assertEqual(actual, expected, msg) {
    if (actual !== expected) {
        throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
    }
}

function assertDeepEqual(actual, expected, msg) {
    const a = JSON.stringify(actual);
    const b = JSON.stringify(expected);
    if (a !== b) {
        throw new Error(`${msg}: expected ${b}, got ${a}`);
    }
}

function test(name, fn) {
    try {
        fn();
        passed++;
        print(`  PASS  ${name}`);
    } catch (err) {
        failed++;
        printerr(`  FAIL  ${name}: ${err.message}`);
    }
}

const sampleAccounts = [
    {type: 'personal', label: 'Personal', path: '/home/manel/Dropbox', subscriptionType: 'Basic'},
];

print('Running statusParser tests...');

test('parseInfoJson parses personal and business accounts sorted with personal first', () => {
    const raw = JSON.stringify({
        business: {path: '/home/manel/Dropbox (Work)', host: 2, is_team: true, subscription_type: 'Business'},
        personal: {path: '/home/manel/Dropbox', host: 1, is_team: false, subscription_type: 'Plus'},
    });
    const accounts = parseInfoJson(raw);
    assertEqual(accounts.length, 2, 'account count');
    assertEqual(accounts[0].type, 'personal', 'first account');
    assertEqual(accounts[0].label, 'Personal', 'first label');
    assertEqual(accounts[0].subscriptionType, 'Plus', 'first subscription');
    assertEqual(accounts[1].type, 'business', 'second account');
    assertEqual(accounts[1].label, 'Business', 'second label');
});

test('parseInfoJson handles null, empty, and malformed JSON safely', () => {
    assertDeepEqual(parseInfoJson(null), [], 'null');
    assertDeepEqual(parseInfoJson(''), [], 'empty');
    assertDeepEqual(parseInfoJson('{broken'), [], 'malformed');
    assertDeepEqual(parseInfoJson('[]'), [], 'array');
});

test('classifies not_installed when client missing and socket unreachable', () => {
    const snap = classifyStatus({
        installed: false,
        accounts: [],
        socketError: {kind: SocketErrorKind.COULDNT_CONNECT, message: 'not running'},
    });
    assertEqual(snap.state, DropboxState.NOT_INSTALLED, 'state');
    assertEqual(snap.title, 'Not installed', 'title');
});

test('classifies not_configured when stopped and no info.json accounts', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: [],
        socketError: {kind: SocketErrorKind.COULDNT_CONNECT, message: 'not running'},
    });
    assertEqual(snap.state, DropboxState.NOT_CONFIGURED, 'state');
});

test('classifies disconnected when stopped with configured account', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        socketError: {kind: SocketErrorKind.COULDNT_CONNECT, message: 'not running'},
    });
    assertEqual(snap.state, DropboxState.DISCONNECTED, 'state');
    assertEqual(snap.title, 'Disconnected', 'title');
});

test('classifies error on socket timeout', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        socketError: {kind: SocketErrorKind.TIMEOUT, message: 'timed out'},
    });
    assertEqual(snap.state, DropboxState.ERROR, 'state');
    assertEqual(snap.title, 'Not responding', 'title');
});

test('classifies error on command_error', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        socketError: {kind: SocketErrorKind.COMMAND_ERROR, message: 'Unknown command'},
    });
    assertEqual(snap.state, DropboxState.ERROR, 'state');
    assertDeepEqual(snap.details, ['Unknown command'], 'details');
});

test('classifies not_configured when linkUrl is present', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: [],
        statusLines: ['Waiting to be linked to a Dropbox account...'],
        linkUrl: 'https://www.dropbox.com/cli_link_nonce?nonce=abc',
    });
    assertEqual(snap.state, DropboxState.NOT_CONFIGURED, 'state');
    assertEqual(snap.linkUrl, 'https://www.dropbox.com/cli_link_nonce?nonce=abc', 'linkUrl');
});

test('classifies connected on Up to date', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        statusLines: ['Up to date'],
    });
    assertEqual(snap.state, DropboxState.CONNECTED, 'state');
    assertEqual(snap.title, 'Up to date', 'title');
    assertDeepEqual(snap.details, [], 'details');
    assertEqual(isActiveState(snap.state), false, 'not active');
});

test('classifies connected on empty statusLines (Idle) when configured', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        statusLines: [],
    });
    assertEqual(snap.state, DropboxState.CONNECTED, 'state');
    assertDeepEqual(snap.details, ['Idle'], 'details');
});

test('classifies syncing with multi-line progress details', () => {
    const lines = [
        'Syncing 12 files (1.4 MB/s, 30 secs left)',
        'Downloading 4 files...',
    ];
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        statusLines: lines,
    });
    assertEqual(snap.state, DropboxState.SYNCING, 'state');
    assertDeepEqual(snap.details, lines, 'details');
    assertEqual(isActiveState(snap.state), true, 'active polling');
});

test('classifies indexing, uploading, starting as syncing', () => {
    for (const line of ['Indexing 240 files...', 'Uploading 3 files (500 KB/s)', 'Starting...']) {
        const snap = classifyStatus({
            installed: true,
            accounts: sampleAccounts,
            statusLines: [line],
        });
        assertEqual(snap.state, DropboxState.SYNCING, `state for "${line}"`);
    }
});

test('classifies paused on Syncing paused', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        statusLines: ['Syncing paused'],
    });
    assertEqual(snap.state, DropboxState.PAUSED, 'state');
    assertEqual(snap.title, 'Syncing paused', 'title');
});

test('classifies connecting on Connecting...', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        statusLines: ['Connecting...'],
    });
    assertEqual(snap.state, DropboxState.CONNECTING, 'state');
    assertEqual(isActiveState(snap.state), true, 'active polling');
});

test('classifies disconnected on offline message', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        statusLines: ["Can't connect to Dropbox"],
    });
    assertEqual(snap.state, DropboxState.DISCONNECTED, 'state');
});

test('classifies error on sync error message', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        statusLines: ["Can't sync 'report.pdf': permission denied"],
    });
    assertEqual(snap.state, DropboxState.ERROR, 'state');
    assertEqual(snap.title, 'Sync error', 'title');
});

test('extractSyncingNames extracts unique quoted filenames from status lines', () => {
    const names = extractSyncingNames([
        'Syncing "development.tar.xz"',
        'Uploading "development.tar.xz"...',
        'Downloading "notes.txt"',
    ]);
    assertDeepEqual(names, ['development.tar.xz', 'notes.txt'], 'extracted names');
});

test('classifies error when a syncing file is reported unsyncable', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        statusLines: ['Syncing "development.tar.xz"', 'Uploading "development.tar.xz"...'],
        unsyncableFiles: ['development.tar.xz'],
    });
    assertEqual(snap.state, DropboxState.ERROR, 'state');
    assertEqual(snap.title, 'Sync error', 'title');
    assertEqual(snap.details[0], 'Can\'t sync "development.tar.xz"', 'unsyncable detail');
});

test('falls back gracefully on unrecognized / localized text', () => {
    const snap = classifyStatus({
        installed: true,
        accounts: sampleAccounts,
        statusLines: ['Actualitzat'],
    });
    assertEqual(snap.state, DropboxState.CONNECTED, 'state');
    assertEqual(snap.title, 'Actualitzat', 'title preserves raw status');
});

print(`\nstatusParser results: ${passed} passed, ${failed} failed`);
if (failed > 0)
    imports.system.exit(1);
