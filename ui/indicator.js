// SPDX-License-Identifier: GPL-3.0-or-later

import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {DropboxState} from '../lib/statusParser.js';

const STATE_VISUALS = Object.freeze({
    [DropboxState.CONNECTED]: {
        iconFile: 'dbox-connected-symbolic.svg',
        stateClass: null,
    },
    [DropboxState.SYNCING]: {
        iconFile: 'dbox-syncing-symbolic.svg',
        stateClass: 'dbox-state-syncing',
    },
    [DropboxState.PAUSED]: {
        iconFile: 'dbox-paused-symbolic.svg',
        stateClass: 'dbox-state-paused',
    },
    [DropboxState.CONNECTING]: {
        iconFile: 'dbox-disconnected-symbolic.svg',
        stateClass: 'dbox-state-dimmed',
    },
    [DropboxState.DISCONNECTED]: {
        iconFile: 'dbox-disconnected-symbolic.svg',
        stateClass: 'dbox-state-dimmed',
    },
    [DropboxState.NOT_CONFIGURED]: {
        iconFile: 'dbox-unconfigured-symbolic.svg',
        stateClass: 'dbox-state-dimmed',
    },
    [DropboxState.NOT_INSTALLED]: {
        iconFile: 'dbox-unconfigured-symbolic.svg',
        stateClass: 'dbox-state-dimmed',
    },
    [DropboxState.ERROR]: {
        iconFile: 'dbox-error-symbolic.svg',
        stateClass: 'dbox-state-error',
    },
});

const ALL_STATE_CLASSES = [
    'dbox-state-syncing',
    'dbox-state-paused',
    'dbox-state-dimmed',
    'dbox-state-error',
];

function abbreviateHome(path) {
    const home = GLib.get_home_dir();
    if (!home || !path)
        return path || '';
    if (path === home)
        return '~';
    if (path.startsWith(`${home}/`))
        return `~${path.slice(home.length)}`;
    return path;
}

function formatUpdatedTime(epochMs) {
    const dt = GLib.DateTime.new_from_unix_local(Math.floor(epochMs / 1000));
    if (!dt)
        return '';
    return dt.format('%H:%M:%S') ?? '';
}

class RefreshMenuItem extends PopupMenu.PopupBaseMenuItem {
    static {
        GObject.registerClass(this);
    }

    constructor(onRefresh) {
        super({
            style_class: 'dbox-menu-refresh-item',
        });
        this._onRefresh = onRefresh;

        this._icon = new St.Icon({
            icon_name: 'view-refresh-symbolic',
            style_class: 'popup-menu-icon',
        });
        this.add_child(this._icon);

        this._label = new St.Label({
            text: 'Refresh',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        this.add_child(this._label);

        this._updatedLabel = new St.Label({
            text: '',
            style_class: 'dbox-menu-updated',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this.add_child(this._updatedLabel);
    }

    setRefreshing(refreshing) {
        this._label.text = refreshing ? 'Refreshing…' : 'Refresh';
        this.reactive = !refreshing;
    }

    setUpdatedAt(epochMs) {
        const formatted = formatUpdatedTime(epochMs);
        this._updatedLabel.text = formatted ? `Updated ${formatted}` : '';
    }

    activate(_event) {
        // Keep the status popover open so the user can see the refreshed status immediately.
        if (this._onRefresh)
            this._onRefresh();
    }
}

export class DBoxIndicator extends PanelMenu.Button {
    static {
        GObject.registerClass(this);
    }

    constructor(extensionDir, onRefresh) {
        super(0.0, 'DBox Indicator', false);

        this._extensionDir = extensionDir;
        this._iconCache = new Map();

        this._panelIcon = new St.Icon({
            style_class: 'system-status-icon dbox-indicator-icon',
        });
        this.add_child(this._panelIcon);
        this.accessible_name = 'Dropbox: Checking status…';

        this._buildMenu(onRefresh);
        this._applyVisual(DropboxState.CONNECTING);
    }

    _getGIcon(iconFile) {
        let gicon = this._iconCache.get(iconFile);
        if (!gicon) {
            const file = this._extensionDir.get_child('icons').get_child(iconFile);
            gicon = new Gio.FileIcon({file});
            this._iconCache.set(iconFile, gicon);
        }
        return gicon;
    }

    _buildMenu(onRefresh) {
        // Section 1: Status header + live detail lines (read-only)
        this._headerItem = new PopupMenu.PopupBaseMenuItem({
            reactive: false,
            can_focus: false,
        });

        const headerOuter = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            style_class: 'dbox-menu-header-box',
        });

        const titleRow = new St.BoxLayout({
            x_expand: true,
            style_class: 'dbox-menu-header-box',
        });

        this._menuIcon = new St.Icon({
            style_class: 'dbox-menu-header-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        titleRow.add_child(this._menuIcon);

        this._titleLabel = new St.Label({
            text: 'Dropbox — Checking…',
            style_class: 'dbox-menu-title',
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        titleRow.add_child(this._titleLabel);
        headerOuter.add_child(titleRow);

        this._detailsLabel = new St.Label({
            text: '',
            style_class: 'dbox-menu-details',
            visible: false,
        });
        this._detailsLabel.clutter_text.line_wrap = true;
        this._detailsLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        this._detailsLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        headerOuter.add_child(this._detailsLabel);

        this._headerItem.add_child(headerOuter);
        this.menu.addMenuItem(this._headerItem);

        // Section 2: Account metadata (shown when ~/.dropbox/info.json is available)
        this._accountSeparator = new PopupMenu.PopupSeparatorMenuItem();
        this._accountSeparator.visible = false;
        this.menu.addMenuItem(this._accountSeparator);

        this._accountSection = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._accountSection);

        // Section 3: Refresh action & timestamp
        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        this._refreshItem = new RefreshMenuItem(onRefresh);
        this.menu.addMenuItem(this._refreshItem);
    }

    _applyVisual(state) {
        const visual = STATE_VISUALS[state] ?? STATE_VISUALS[DropboxState.ERROR];
        const gicon = this._getGIcon(visual.iconFile);

        this._panelIcon.gicon = gicon;
        this._menuIcon.gicon = gicon;

        for (const cls of ALL_STATE_CLASSES)
            this._panelIcon.remove_style_class_name(cls);

        if (visual.stateClass)
            this._panelIcon.add_style_class_name(visual.stateClass);
    }

    _updateAccounts(accounts) {
        this._accountSection.removeAll();

        if (!accounts || accounts.length === 0) {
            this._accountSeparator.visible = false;
            return;
        }

        this._accountSeparator.visible = true;

        for (const account of accounts) {
            const item = new PopupMenu.PopupBaseMenuItem({
                reactive: false,
                can_focus: false,
            });

            const box = new St.BoxLayout({
                orientation: Clutter.Orientation.VERTICAL,
                x_expand: true,
                style_class: 'dbox-menu-account-box',
            });

            const accountLabel = account.subscriptionType
                ? `${account.label} (${account.subscriptionType})`
                : account.label;

            box.add_child(this._createMetaRow('Account', accountLabel));
            box.add_child(this._createMetaRow('Folder', abbreviateHome(account.path)));

            item.add_child(box);
            this._accountSection.addMenuItem(item);
        }
    }

    _createMetaRow(keyText, valueText) {
        const row = new St.BoxLayout({
            x_expand: true,
            style_class: 'dbox-menu-meta-row',
        });

        const keyLabel = new St.Label({
            text: keyText,
            style_class: 'dbox-menu-meta-key',
            y_align: Clutter.ActorAlign.START,
        });
        row.add_child(keyLabel);

        const valueLabel = new St.Label({
            text: valueText,
            style_class: 'dbox-menu-meta-value',
            x_expand: true,
            y_align: Clutter.ActorAlign.START,
        });
        valueLabel.clutter_text.line_wrap = true;
        valueLabel.clutter_text.line_wrap_mode = Pango.WrapMode.WORD_CHAR;
        valueLabel.clutter_text.ellipsize = Pango.EllipsizeMode.NONE;
        row.add_child(valueLabel);

        return row;
    }

    setRefreshing(refreshing) {
        this._refreshItem?.setRefreshing(refreshing);
    }

    updateSnapshot(snapshot) {
        this._applyVisual(snapshot.state);
        this.accessible_name = `Dropbox: ${snapshot.title}`;
        this._titleLabel.text = `Dropbox — ${snapshot.title}`;

        const detailLines = Array.isArray(snapshot.details) ? [...snapshot.details] : [];
        if (snapshot.linkUrl && !detailLines.some(line => line.includes(snapshot.linkUrl)))
            detailLines.push(`Link URL: ${snapshot.linkUrl}`);

        if (detailLines.length > 0) {
            this._detailsLabel.text = detailLines.join('\n');
            this._detailsLabel.visible = true;
        } else {
            this._detailsLabel.text = '';
            this._detailsLabel.visible = false;
        }

        this._updateAccounts(snapshot.accounts);
        this._refreshItem.setUpdatedAt(snapshot.updatedAt);
    }

    destroy() {
        this._iconCache.clear();
        super.destroy();
    }
}
