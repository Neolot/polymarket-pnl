import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gio from 'gi://Gio';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;

export default class PolymarketPreferences extends ExtensionPreferences {

    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;

        // ── Page: Account ────────────────────────────────────────────────────
        const accountPage = new Adw.PreferencesPage({
            title: 'Account',
            icon_name: 'user-info-symbolic',
        });
        window.add(accountPage);

        const accountGroup = new Adw.PreferencesGroup({
            title: 'Polymarket Wallet',
            description: 'Enter your Polymarket proxy wallet address (starts with 0x) '
                       + 'and click Apply. You can find it in your Polymarket profile URL.',
        });
        accountPage.add(accountGroup);

        // Wallet address entry row (saved on Apply to avoid keystroke storms)
        const addressRow = new Adw.EntryRow({
            title: 'Wallet Address',
            show_apply_button: true,
        });
        const initialAddress = settings.get_string('wallet-address');
        addressRow.set_text(initialAddress);
        this._validateAddress(initialAddress, addressRow);

        addressRow.connect('changed', (row) => {
            this._validateAddress(row.get_text().trim(), row);
        });
        addressRow.connect('apply', (row) => {
            const val = row.get_text().trim();
            this._validateAddress(val, row);
            if (!val || ADDRESS_RE.test(val)) {
                if (val !== row.get_text())
                    row.set_text(val);
                if (settings.get_string('wallet-address') !== val)
                    settings.set_string('wallet-address', val);
            }
        });
        accountGroup.add(addressRow);

        // Status / help label
        const helpRow = new Adw.ActionRow({
            title: 'How to find your address',
            subtitle: 'Open polymarket.com → Profile → copy the 0x… address (42 characters) from the URL bar',
            activatable: false,
        });
        accountGroup.add(helpRow);

        // ── Page: Display ────────────────────────────────────────────────────
        const displayPage = new Adw.PreferencesPage({
            title: 'Display',
            icon_name: 'preferences-desktop-symbolic',
        });
        window.add(displayPage);

        const panelGroup = new Adw.PreferencesGroup({
            title: 'Panel',
            description: 'Controls what appears in the GNOME top bar.',
        });
        displayPage.add(panelGroup);

        // Panel mode selector
        const modeModel = new Gtk.StringList();
        modeModel.append('Total P&L');
        modeModel.append('P&L 1D');
        modeModel.append('P&L 1W');
        modeModel.append('P&L 1M');
        modeModel.append('P&L 1Y');
        modeModel.append('Portfolio Value');

        const modeValues = ['total', '1d', '1w', '1m', '1y', 'portfolio'];
        const getModeIndex = (mode) => {
            const idx = modeValues.indexOf(mode);
            return idx === -1 ? 0 : idx;
        };

        const modeRow = new Adw.ComboRow({
            title: 'Panel Value',
            subtitle: 'Which figure to show in the top bar',
            model: modeModel,
            selected: getModeIndex(settings.get_string('panel-mode')),
        });
        modeRow.connect('notify::selected', (row) => {
            const nextMode = modeValues[row.selected];
            if (nextMode && settings.get_string('panel-mode') !== nextMode)
                settings.set_string('panel-mode', nextMode);
        });
        panelGroup.add(modeRow);

        // ── Page: Advanced ───────────────────────────────────────────────────
        const advPage = new Adw.PreferencesPage({
            title: 'Advanced',
            icon_name: 'preferences-system-symbolic',
        });
        window.add(advPage);

        const timerGroup = new Adw.PreferencesGroup({
            title: 'Auto-Refresh',
            description: 'How often the extension polls the Polymarket API.',
        });
        advPage.add(timerGroup);

        // Refresh interval spin row (two-way bound to GSettings)
        const intervalRow = new Adw.SpinRow({
            title: 'Refresh Interval',
            subtitle: 'Seconds between automatic data refreshes (min 10 s)',
            adjustment: new Gtk.Adjustment({
                lower: 10,
                upper: 3600,
                step_increment: 10,
                page_increment: 60,
                value: settings.get_int('refresh-interval'),
            }),
        });
        settings.bind('refresh-interval', intervalRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        timerGroup.add(intervalRow);

        // Info about rate limits
        const rateRow = new Adw.ActionRow({
            title: 'API Rate Limits',
            subtitle: 'Polymarket Data API is public and allows reasonable request rates. '
                    + '60 s interval is recommended.',
            activatable: false,
        });
        timerGroup.add(rateRow);

        // ── Sync external GSettings changes ──────────────────────────────────
        let addrConn = settings.connect('changed::wallet-address', () => {
            const current = settings.get_string('wallet-address');
            if (addressRow.get_text().trim() !== current)
                addressRow.set_text(current);
            this._validateAddress(current, addressRow);
        });
        let modeConn = settings.connect('changed::panel-mode', () => {
            const idx = getModeIndex(settings.get_string('panel-mode'));
            if (modeRow.selected !== idx)
                modeRow.selected = idx;
        });

        window.connect('close-request', () => {
            if (addrConn) {
                settings.disconnect(addrConn);
                addrConn = 0;
            }
            if (modeConn) {
                settings.disconnect(modeConn);
                modeConn = 0;
            }
            return false;
        });
    }

    // ── Inline address validation ────────────────────────────────────────────

    _validateAddress(val, row) {
        if (!val) {
            row.remove_css_class('success');
            row.remove_css_class('error');
            return;
        }
        if (ADDRESS_RE.test(val)) {
            row.remove_css_class('error');
            row.add_css_class('success');
        } else {
            row.remove_css_class('success');
            row.add_css_class('error');
        }
    }
}
