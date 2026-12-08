// SPDX-License-Identifier: GPL-3.0-or-later

import Adw from 'gi://Adw';
import Gio from 'gi://Gio';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class DBoxIndicatorPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        window._settings = this.getSettings();

        const page = new Adw.PreferencesPage({
            title: 'Appearance',
            icon_name: 'preferences-desktop-appearance-symbolic',
        });

        const group = new Adw.PreferencesGroup({
            title: 'Top Bar Indicator',
            description: 'Customize how status changes appear in the GNOME top bar.',
        });

        const colorRow = new Adw.SwitchRow({
            title: 'Use status colors',
            subtitle: 'Tint the indicator pill in vivid orange while syncing, green briefly when synced, and red on errors.',
        });

        window._settings.bind(
            'use-status-colors',
            colorRow,
            'active',
            Gio.SettingsBindFlags.DEFAULT
        );

        group.add(colorRow);
        page.add(group);
        window.add(page);
    }
}
