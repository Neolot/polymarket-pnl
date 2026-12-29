// extension.js  –  Polymarket P&L GNOME Shell Extension  (Data API v2)
import GObject from 'gi://GObject';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Soup from 'gi://Soup?version=3.0';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';

Gio._promisify(Soup.Session.prototype, 'send_and_read_async', 'send_and_read_finish');

const DATA_API_BASE = 'https://data-api.polymarket.com/v2';
const POLYGON_RPCS  = [
    'https://polygon-bor-rpc.publicnode.com',
    'https://polygon.drpc.org',
    'https://1rpc.io/matic',
];
const COLLATERAL_TOKENS = [
    { symbol: 'USDC.e', address: '0x2791Bca1f2de4661ED88A30C99A7a9449Aa84174', decimals: 6 },
    { symbol: 'pUSD',   address: '0xC011a7E12a19f7B1f670d46F03B03f3342E82DFB', decimals: 6 },
];
const ADDRESS_RE    = /^0x[0-9a-fA-F]{40}$/;
const MAX_RETRIES   = 3;
const MAX_PAGES     = 10;
const TEXT_ENCODER  = new TextEncoder();
const TEXT_DECODER  = new TextDecoder();

const STATE_CLASSES = [
    'polymarket-pnl-positive',
    'polymarket-pnl-negative',
    'polymarket-pnl-error',
];

// ─────────────────────────────────────────────────────────────────────────────
//  Helpers
// ─────────────────────────────────────────────────────────────────────────────

function formatUSD(value) {
    if (!Number.isFinite(value)) return '–';
    const normalized = Math.abs(value) < 0.005 ? 0 : value;
    const abs = Math.abs(normalized).toFixed(2);
    const sign = normalized >= 0 ? '+' : '−';
    return `${sign}$${abs}`;
}

function formatCurrency(value) {
    if (!Number.isFinite(value)) return '–';
    const normalized = Math.abs(value) < 0.005 ? 0 : value;
    const abs = Math.abs(normalized).toFixed(2);
    const sign = normalized < 0 ? '−' : '';
    return `${sign}$${abs}`;
}

function redactAddress(str) {
    return String(str).replace(/0x[0-9a-fA-F]{40}/g,
        (addr) => `${addr.slice(0, 6)}…${addr.slice(-4)}`);
}

function setStateClass(widget, className) {
    for (const cls of STATE_CLASSES)
        widget.remove_style_class_name(cls);
    if (className)
        widget.add_style_class_name(className);
}

// ─────────────────────────────────────────────────────────────────────────────
//  Panel Indicator
// ─────────────────────────────────────────────────────────────────────────────

const PolymarketIndicator = GObject.registerClass(
class PolymarketIndicator extends PanelMenu.Button {

    _init(extension) {
        super._init(0.0, 'Polymarket P&L', false);

        this._ext             = extension;
        this._settings        = extension.getSettings();
        this._http            = new Soup.Session({
            timeout: 20,
            user_agent: 'polymarket-pnl-gnome-extension/1.0',
        });
        this._cancellable     = new Gio.Cancellable();
        this._destroyed       = false;
        this._refreshTimer    = null;
        this._retryTimers     = new Set();
        this._loading         = false;
        this._fetchGeneration = 0;
        this._lastMetrics     = null;
        this._lastCash        = null;
        this._lastPanelText   = null;

        // ── Panel label ──────────────────────────────────────────────────────
        const box = new St.BoxLayout({ style_class: 'panel-status-menu-box' });

        this._icon = new St.Icon({
            gicon: Gio.icon_new_for_string(
                `${extension.path}/icons/polymarket-pnl-symbolic.svg`
            ),
            style_class: 'system-status-icon polymarket-pnl-icon',
        });

        this._label = new St.Label({
            text: 'PM …',
            y_align: Clutter.ActorAlign.CENTER,
        });

        box.add_child(this._icon);
        box.add_child(this._label);
        this.add_child(box);

        // ── Dropdown ─────────────────────────────────────────────────────────
        this._statusItem = new PopupMenu.PopupMenuItem('', { reactive: false });
        this._statusItem.label.add_style_class_name('polymarket-pnl-status');
        this.menu.addMenuItem(this._statusItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._rows = {};
        const rowDefs = [
            ['portfolio', 'Portfolio value:'],
            ['cash',      'Cash:'],
            ['openPos',   'Open positions:'],
            ['pnl1d',     'P&L 1D:'],
            ['pnl1w',     'P&L 1W:'],
            ['pnl1m',     'P&L 1M:'],
            ['pnl1y',     'P&L 1Y:'],
            ['total',     'Total P&L:'],
        ];
        for (const [key, label] of rowDefs) {
            const item = new PopupMenu.PopupMenuItem(
                `${label.padEnd(18)} –`, { reactive: false }
            );
            item.label.add_style_class_name('polymarket-pnl-row');
            this.menu.addMenuItem(item);
            this._rows[key] = { item, label };
        }

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const refreshItem = new PopupMenu.PopupMenuItem('⟳  Refresh now');
        refreshItem.connect('activate', () => this._fetchData());
        this.menu.addMenuItem(refreshItem);

        const settingsItem = new PopupMenu.PopupMenuItem('⚙  Settings');
        settingsItem.connect('activate', () => this._ext?.openPreferences());
        this.menu.addMenuItem(settingsItem);

        // ── Settings changes ─────────────────────────────────────────────────
        this._settingsConn = this._settings.connect('changed', (_s, key) => {
            if (key === 'refresh-interval') {
                this._startTimer();
            } else if (key === 'panel-mode') {
                if (this._lastMetrics)
                    this._renderData(this._lastMetrics);
            } else if (key === 'wallet-address') {
                this._cancelPending();
                this._lastMetrics   = null;
                this._lastCash      = null;
                this._lastPanelText = null;
                this._resetRows();
                this._fetchData();
            }
        });

        // ── Boot ─────────────────────────────────────────────────────────────
        this._fetchData();
        this._startTimer();
    }

    // ── Timers & cancellation ────────────────────────────────────────────────

    _startTimer() {
        this._stopTimer();
        const secs = this._settings.get_int('refresh-interval');
        if (secs > 0) {
            this._refreshTimer = GLib.timeout_add_seconds(
                GLib.PRIORITY_DEFAULT, secs,
                () => { this._fetchData(); return GLib.SOURCE_CONTINUE; }
            );
        }
    }

    _stopTimer() {
        if (this._refreshTimer !== null) {
            GLib.source_remove(this._refreshTimer);
            this._refreshTimer = null;
        }
    }

    _clearRetryTimers() {
        for (const entry of this._retryTimers) {
            GLib.source_remove(entry.id);
            entry.resolve();
        }
        this._retryTimers.clear();
    }

    _cancelPending() {
        this._fetchGeneration++;
        this._loading = false;
        this._clearRetryTimers();
        this._cancellable?.cancel();
        this._cancellable = new Gio.Cancellable();
    }

    // ── Orchestrator ─────────────────────────────────────────────────────────

    async _fetchData() {
        if (this._loading || this._destroyed) return;

        const address = this._settings.get_string('wallet-address').trim();
        if (!address) { this._setError('Set wallet in Settings'); return; }
        if (!ADDRESS_RE.test(address)) {
            this._setError('Invalid address format');
            return;
        }

        const gen = ++this._fetchGeneration;
        const cancellable = this._cancellable;
        this._loading = true;

        if (!this._lastMetrics) {
            setStateClass(this._label, null);
            this._label.set_text('PM …');
        }
        this._statusItem.label.set_text(this._lastMetrics ? 'Refreshing…' : 'Loading…');

        try {
            // Fetch positions and on-chain cash in parallel; positions warms up
            // the HTTP/2 TLS connection to data-api.polymarket.com before the 4 PnL requests.
            const [positions, cashResult] = await Promise.all([
                this._fetchPositions(address, cancellable),
                this._fetchCashBalance(address, cancellable, gen),
            ]);
            const [series1d, series1w, series1m, seriesMax] = await Promise.all([
                this._fetchPnLSeries(address, '1d', '1h', cancellable),
                this._fetchPnLSeries(address, '1w', '3h', cancellable),
                this._fetchPnLSeries(address, '1m', '1d', cancellable),
                this._fetchPnLSeries(address, 'max', '1d', cancellable),
            ]);

            if (this._destroyed || gen !== this._fetchGeneration) return;

            this._lastMetrics = this._computePnL(
                positions, cashResult, series1d, series1w, series1m, seriesMax
            );
            this._renderData(this._lastMetrics);
        } catch (err) {
            if (this._destroyed || err.isCancelled || gen !== this._fetchGeneration) return;

            console.error(`[polymarket-pnl] ${redactAddress(err.message ?? err)}`);
            if (err.isNetwork)
                this._setError('Network/TLS error – check connection');
            else if (err.httpStatus)
                this._setError(`API error (HTTP ${err.httpStatus}) – check logs`);
            else
                this._setError('API error – check logs');
        } finally {
            if (gen === this._fetchGeneration)
                this._loading = false;
        }
    }

    // ── /v2/positions ────────────────────────────────────────────────────────

    async _fetchPositions(address, cancellable) {
        const allPositions = [];
        let cursor = null;

        for (let page = 0; page < MAX_PAGES; page++) {
            let url = `${DATA_API_BASE}/positions?user=${encodeURIComponent(address)}`
                    + '&sizeThreshold=0&limit=500';
            if (cursor)
                url += `&cursor=${encodeURIComponent(cursor)}`;

            const resp = await this._getJSON(url, cancellable);
            if (!resp || !Array.isArray(resp.data))
                throw new Error('v2/positions: unexpected response format');

            allPositions.push(...resp.data);

            const pagination = resp.pagination;
            if (pagination && pagination.has_more && pagination.next_cursor) {
                if (page === MAX_PAGES - 1) {
                    console.warn(
                        `[polymarket-pnl] Positions truncated at ${allPositions.length} items (MAX_PAGES=${MAX_PAGES})`
                    );
                }
                cursor = pagination.next_cursor;
            } else {
                break;
            }
        }

        return allPositions;
    }

    // ── /v2/user-pnl series ──────────────────────────────────────────────────

    async _fetchPnLSeries(address, interval, fidelity, cancellable) {
        const url = `${DATA_API_BASE}/user-pnl?user=${encodeURIComponent(address)}`
                  + `&interval=${encodeURIComponent(interval)}`
                  + `&fidelity=${encodeURIComponent(fidelity)}`;
        const resp = await this._getJSON(url, cancellable);

        const points = resp?.data?.points;
        if (!Array.isArray(points)) {
            const msg = resp?.error ?? 'unexpected response format';
            throw new Error(`v2/user-pnl (${interval}): ${msg}`);
        }

        const series = [];
        for (const pt of points) {
            const rawT = pt?.timestamp;
            const rawP = pt?.economic_pnl ?? pt?.position_pnl ?? pt?.p;
            if (rawT === null || rawT === undefined || rawT === '') continue;
            if (rawP === null || rawP === undefined || rawP === '') continue;
            const t = Number(rawT);
            const p = Number(rawP);
            if (Number.isFinite(t) && Number.isFinite(p))
                series.push({ t, p });
        }
        series.sort((a, b) => a.t - b.t);
        return series;
    }

    // ── On-chain cash balance (USDC.e + pUSD on Polygon) ─────────────────────

    async _fetchCashBalance(address, cancellable, gen) {
        const callData = '0x70a08231' + address.slice(2).toLowerCase().padStart(64, '0');

        for (const rpcUrl of POLYGON_RPCS) {
            if (this._destroyed || cancellable.is_cancelled())
                return { balance: this._lastCash, stale: true };

            try {
                const balances = await Promise.all(COLLATERAL_TOKENS.map(async (token, idx) => {
                    const resp = await this._postJSON(rpcUrl, {
                        jsonrpc: '2.0',
                        id: idx + 1,
                        method: 'eth_call',
                        params: [{ to: token.address, data: callData }, 'latest'],
                    }, cancellable);
                    if (resp?.error || typeof resp?.result !== 'string' || !resp.result.startsWith('0x'))
                        throw new Error(resp?.error?.message ?? `Invalid RPC response for ${token.symbol}`);
                    const raw = resp.result === '0x' ? 0n : BigInt(resp.result);
                    return Number(raw) / (10 ** token.decimals);
                }));

                const totalCash = balances.reduce((sum, v) => sum + v, 0);
                if (!this._destroyed && gen === this._fetchGeneration)
                    this._lastCash = totalCash;
                return { balance: totalCash, stale: false };
            } catch (err) {
                if (this._destroyed || err.isCancelled) throw err;
                console.warn(
                    `[polymarket-pnl] Cash RPC (${rpcUrl}) failed: ${redactAddress(err.message ?? err)}`
                );
            }
        }

        return { balance: this._lastCash, stale: true };
    }

    async _postJSON(url, payload, cancellable) {
        if (this._destroyed || cancellable.is_cancelled()) {
            const err = new Error('Cancelled');
            err.isCancelled = true;
            throw err;
        }

        const msg = Soup.Message.new('POST', url);
        msg.request_headers.append('Accept', 'application/json');
        const bodyBytes = new GLib.Bytes(TEXT_ENCODER.encode(JSON.stringify(payload)));
        msg.set_request_body_from_bytes('application/json', bodyBytes);

        let bytes;
        try {
            bytes = await this._http.send_and_read_async(
                msg, GLib.PRIORITY_DEFAULT, cancellable
            );
        } catch (err) {
            if (this._destroyed || cancellable.is_cancelled()
                || err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED)) {
                const cancelErr = new Error('Cancelled');
                cancelErr.isCancelled = true;
                throw cancelErr;
            }
            throw err;
        }

        const status = msg.get_status();
        const raw    = bytes?.get_data();
        const text   = raw ? TEXT_DECODER.decode(raw) : '';
        if (status !== Soup.Status.OK)
            throw new Error(`HTTP ${status}`);

        return JSON.parse(text);
    }

    // ── Low-level fetch with retries ─────────────────────────────────────────

    _sleep(ms, cancellable) {
        return new Promise((resolve) => {
            if (this._destroyed || cancellable.is_cancelled()) { resolve(); return; }
            const entry = { id: 0, resolve };
            entry.id = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this._retryTimers.delete(entry);
                resolve();
                return GLib.SOURCE_REMOVE;
            });
            this._retryTimers.add(entry);
        });
    }

    async _getJSON(url, cancellable) {
        let lastErr = null;

        for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
            if (this._destroyed || cancellable.is_cancelled()) {
                const err = new Error('Cancelled');
                err.isCancelled = true;
                throw err;
            }

            const msg = Soup.Message.new('GET', url);
            msg.request_headers.append('Accept', 'application/json');

            let bytes;
            try {
                bytes = await this._http.send_and_read_async(
                    msg, GLib.PRIORITY_DEFAULT, cancellable
                );
            } catch (err) {
                const isCancelled = this._destroyed || cancellable.is_cancelled()
                    || Boolean(err?.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED));
                if (isCancelled) {
                    const cancelErr = new Error('Cancelled');
                    cancelErr.isCancelled = true;
                    throw cancelErr;
                }
                const netErr = new Error(err?.message ?? String(err));
                netErr.isNetwork = true;
                lastErr = netErr;
                if (attempt < MAX_RETRIES) {
                    await this._sleep(500 * (attempt + 1), cancellable);
                    continue;
                }
                throw netErr;
            }

            const status = msg.get_status();
            const raw    = bytes?.get_data();
            const text   = raw ? TEXT_DECODER.decode(raw) : '';

            if (status === Soup.Status.OK) {
                return JSON.parse(text);
            }

            let detail = '';
            try {
                const parsed = JSON.parse(text);
                if (parsed?.error) detail = `: ${parsed.error}`;
            } catch (_e) { /* non-JSON error body */ }

            const httpErr = new Error(`HTTP ${status} (${redactAddress(url)})${detail}`);
            httpErr.httpStatus = status;

            // Retry only on transient rate-limit or 5xx responses
            const retryable = status === 429 || (status >= 500 && status < 600);
            if (retryable && attempt < MAX_RETRIES) {
                const retryAfter = parseInt(
                    msg.response_headers.get_one('Retry-After') ?? '', 10
                );
                const delayMs = Number.isFinite(retryAfter) && retryAfter > 0
                    ? Math.min(retryAfter * 1000, 10000)
                    : 1000 * (attempt + 1);
                lastErr = httpErr;
                await this._sleep(delayMs, cancellable);
                continue;
            }

            throw httpErr;
        }

        throw lastErr ?? new Error('Request failed');
    }

    // ── P&L math ─────────────────────────────────────────────────────────────

    _computePnL(positions, cashResult, series1d, series1w, series1m, seriesMax) {
        const cashBalance = cashResult.balance;
        const cashStale   = cashResult.stale;

        // ── Portfolio value & open position count ────────────────────────────
        let positionsValue = 0;
        let openCount      = 0;

        for (const pos of positions) {
            const currentValue = parseFloat(pos.current_value ?? pos.currentValue ?? 0);
            const size         = parseFloat(pos.current_size  ?? pos.size         ?? 0);
            const status       = pos.status ?? '';
            const redeemable   = !!pos.redeemable
                              || status === 'REDEEMABLE'
                              || status === 'REDEEMABLE_LOST';

            if (Number.isFinite(currentValue))
                positionsValue += currentValue;

            if (Number.isFinite(size) && size > 0.01 && !redeemable
                && (!status || status === 'OPEN' || status === 'MERGEABLE')) {
                openCount++;
            }
        }

        const portfolioValue = positionsValue + (Number.isFinite(cashBalance) ? cashBalance : 0);

        // ── Period delta helper ──────────────────────────────────────────────
        // Given a sorted series [{t, p}, ...], returns last.p − first.p.
        // Returns 0 for an empty or single-element series.
        const delta = (series) => {
            if (!series || series.length === 0) return 0;
            return series[series.length - 1].p - series[0].p;
        };

        // ── Total P&L from max series (last point's cumulative p) ────────────
        let totalPnL;
        if (seriesMax && seriesMax.length > 0) {
            totalPnL = seriesMax[seriesMax.length - 1].p;
        } else if (series1d && series1d.length > 0) {
            totalPnL = series1d[series1d.length - 1].p;
        } else {
            totalPnL = 0;
        }

        // ── Period deltas ────────────────────────────────────────────────────
        const pnl1d = delta(series1d);
        const pnl1w = delta(series1w);
        const pnl1m = delta(series1m);

        // ── 1Y P&L from max series ───────────────────────────────────────────
        // P&L over the last 365 days = cumulative now − cumulative one year ago.
        // Baseline is the last point at/before (now − 365d). If the account is
        // younger than 1 year, no P&L existed a year ago → baseline is 0, so the
        // 1Y figure equals the all-time Total (as expected).
        let pnl1y = 0;
        if (seriesMax && seriesMax.length > 0) {
            const nowSec     = Math.floor(Date.now() / 1000);
            const oneYearAgo = nowSec - 365 * 86400;
            const last       = seriesMax[seriesMax.length - 1];
            let baseline = 0;
            for (const pt of seriesMax) {
                if (pt.t <= oneYearAgo) baseline = pt.p;
                else break;
            }
            pnl1y = last.p - baseline;
        }

        return {
            totalPnL, pnl1d, pnl1w, pnl1m, pnl1y,
            portfolioValue, cashBalance, cashStale, openCount,
        };
    }

    // ── Render ───────────────────────────────────────────────────────────────

    _renderData(m) {
        const mode = this._settings.get_string('panel-mode');
        if (mode === 'portfolio') {
            setStateClass(this._label, null);
            this._lastPanelText = `PM ${formatCurrency(m.portfolioValue)}`;
            this._label.set_text(this._lastPanelText);
        } else {
            let panelValue;
            switch (mode) {
                case '1d': panelValue = m.pnl1d;    break;
                case '1w': panelValue = m.pnl1w;    break;
                case '1m': panelValue = m.pnl1m;    break;
                case '1y': panelValue = m.pnl1y;    break;
                default:   panelValue = m.totalPnL; break;
            }

            const isNegative = Number.isFinite(panelValue) && panelValue <= -0.005;
            setStateClass(
                this._label,
                isNegative ? 'polymarket-pnl-negative' : 'polymarket-pnl-positive'
            );
            this._lastPanelText = `PM ${formatUSD(panelValue)}`;
            this._label.set_text(this._lastPanelText);
        }

        const setPnL = (key, value) => {
            const { item, label } = this._rows[key];
            const isNegative = Number.isFinite(value) && value <= -0.005;
            item.label.set_text(`${label.padEnd(18)} ${formatUSD(value)}`);
            setStateClass(
                item.label,
                isNegative ? 'polymarket-pnl-negative' : 'polymarket-pnl-positive'
            );
        };

        const set = (key, value) => {
            const { item, label } = this._rows[key];
            item.label.set_text(`${label.padEnd(18)} ${value}`);
            setStateClass(item.label, null);
        };

        setPnL('total',   m.totalPnL);
        setPnL('pnl1d',   m.pnl1d);
        setPnL('pnl1w',   m.pnl1w);
        setPnL('pnl1m',   m.pnl1m);
        setPnL('pnl1y',   m.pnl1y);
        set('portfolio',  formatCurrency(m.portfolioValue));
        set('cash',       m.cashBalance === null
            ? 'N/A'
            : `${formatCurrency(m.cashBalance)}${m.cashStale ? ' (stale)' : ''}`);
        set('openPos',    `${m.openCount}`);

        const now = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
        const cashNote = m.cashStale
            ? (m.cashBalance === null ? '  ·  cash RPC unavailable' : '  ·  cash stale')
            : '';
        this._statusItem.label.set_text(
            `Updated ${now}  ·  ${m.openCount} open${cashNote}`
        );
    }

    _resetRows() {
        for (const { item, label } of Object.values(this._rows)) {
            item.label.set_text(`${label.padEnd(18)} –`);
            setStateClass(item.label, null);
        }
    }

    _setError(msg) {
        if (this._lastMetrics && this._lastPanelText) {
            this._label.set_text(`${this._lastPanelText} ⚠`);
            this._statusItem.label.set_text(`⚠ ${msg}`);
        } else {
            this._resetRows();
            setStateClass(this._label, 'polymarket-pnl-error');
            this._label.set_text('PM ⚠');
            this._statusItem.label.set_text(msg);
        }
    }

    // ── Cleanup ──────────────────────────────────────────────────────────────

    destroy() {
        if (!this._destroyed) {
            this._destroyed = true;
            this._fetchGeneration++;
            this._stopTimer();
            this._clearRetryTimers();
            if (this._settingsConn && this._settings) {
                this._settings.disconnect(this._settingsConn);
                this._settingsConn = null;
            }
            this._cancellable?.cancel();
            this._http?.abort();

            this._cancellable   = null;
            this._http          = null;
            this._settings      = null;
            this._ext           = null;
            this._lastMetrics   = null;
            this._lastCash      = null;
            this._lastPanelText = null;
            this._rows          = null;
            this._icon          = null;
            this._label         = null;
            this._statusItem    = null;
        }
        super.destroy();
    }
});

// ─────────────────────────────────────────────────────────────────────────────
//  Extension entry point
// ─────────────────────────────────────────────────────────────────────────────

export default class PolymarketPnLExtension extends Extension {
    enable() {
        this._indicator = new PolymarketIndicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 1, 'right');
    }

    disable() {
        this._indicator?.destroy();
        this._indicator = null;
    }
}
