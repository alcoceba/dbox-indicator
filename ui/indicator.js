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

const OPACITY_FULL = 255;
const OPACITY_PAUSED = Math.round(255 * 0.75);
const OPACITY_DIMMED = Math.round(255 * 0.55);
const OPACITY_MENU_DETAILS = Math.round(255 * 0.85);
const OPACITY_MENU_META_KEY = Math.round(255 * 0.7);
const OPACITY_MENU_UPDATED = Math.round(255 * 0.55);

const STATE_VISUALS = Object.freeze({
    [DropboxState.CONNECTED]: {
        statusIconName: null,
        opacity: OPACITY_FULL,
    },
    [DropboxState.SYNCING]: {
        statusIconName: 'view-refresh-symbolic',
        opacity: OPACITY_FULL,
    },
    [DropboxState.PAUSED]: {
        statusIconName: 'media-playback-pause-symbolic',
        opacity: OPACITY_PAUSED,
    },
    [DropboxState.CONNECTING]: {
        statusIconName: 'view-refresh-symbolic',
        opacity: OPACITY_DIMMED,
    },
    [DropboxState.DISCONNECTED]: {
        statusIconName: 'action-unavailable-symbolic',
        opacity: OPACITY_DIMMED,
    },
    [DropboxState.NOT_CONFIGURED]: {
        statusIconName: 'dialog-question-symbolic',
        opacity: OPACITY_DIMMED,
    },
    [DropboxState.NOT_INSTALLED]: {
        statusIconName: 'dialog-question-symbolic',
        opacity: OPACITY_DIMMED,
    },
    [DropboxState.ERROR]: {
        statusIconName: 'dialog-warning-symbolic',
        opacity: OPACITY_FULL,
    },
});

const PILL_CLASSES = Object.freeze({
    syncing: 'dbox-pill-syncing',
    synced: 'dbox-pill-synced',
    error: 'dbox-pill-error',
});

const ALL_PILL_CLASSES = Object.values(PILL_CLASSES);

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
    return dt.format('%H:%M') ?? '';
}

class RefreshMenuItem extends PopupMenu.PopupBaseMenuItem {
    static {
        GObject.registerClass({
            GTypeName: 'DBoxIndicatorRefreshMenuItem',
        }, this);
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
            opacity: OPACITY_MENU_UPDATED,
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
        GObject.registerClass({
            GTypeName: 'DBoxIndicatorButton',
        }, this);
    }

    constructor(extensionDir, onRefresh) {
        super(0.0, 'DBox Indicator', false);

        this._extensionDir = extensionDir;
        const iconFile = this._extensionDir.get_child('icons').get_child('dbox-symbolic.svg');
        this._dboxIcon = new Gio.FileIcon({file: iconFile});

        this.add_style_class_name('dbox-panel-button');

        this._panelBox = new St.BoxLayout({
            style_class: 'dbox-panel-box',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._panelIcon = new St.Icon({
            gicon: this._dboxIcon,
            style_class: 'system-status-icon dbox-indicator-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._panelBox.add_child(this._panelIcon);

        this._statusIcon = new St.Icon({
            style_class: 'system-status-icon dbox-status-icon',
            y_align: Clutter.ActorAlign.CENTER,
            visible: false,
        });
        this._panelBox.add_child(this._statusIcon);

        this.add_child(this._panelBox);
        this.accessible_name = 'Dropbox: Checking status…';

        this._buildMenu(onRefresh);
        this._applyVisual(DropboxState.CONNECTING, {pillTone: null, showSyncedBadge: false});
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
            gicon: this._dboxIcon,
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
            opacity: OPACITY_MENU_DETAILS,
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

    _applyVisual(state, {pillTone = null, showSyncedBadge = false} = {}) {
        const visual = STATE_VISUALS[state] ?? STATE_VISUALS[DropboxState.ERROR];

        const statusIconName = showSyncedBadge
            ? 'object-select-symbolic'
            : visual.statusIconName;

        if (statusIconName) {
            this._statusIcon.icon_name = statusIconName;
            this._statusIcon.visible = true;
        } else {
            this._statusIcon.visible = false;
        }

        for (const cls of ALL_PILL_CLASSES)
            this.remove_style_class_name(cls);

        const pillClass = pillTone ? PILL_CLASSES[pillTone] : null;
        if (pillClass)
            this.add_style_class_name(pillClass);

        this._panelBox.opacity = pillClass ? OPACITY_FULL : visual.opacity;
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
            opacity: OPACITY_MENU_META_KEY,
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

    updateSnapshot(snapshot, visualOptions = {}) {
        this._applyVisual(snapshot.state, visualOptions);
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
        this._dboxIcon = null;
        super.destroy();
    }
}
