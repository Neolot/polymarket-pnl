# Polymarket P&L — GNOME Shell Extension

Displays your Polymarket **Profit & Loss** or **Portfolio Value** in the GNOME top panel, updated automatically.

## Features

- **Panel indicator** — shows P&L or portfolio value in real time with a native symbolic icon
- **Dropdown** — Total P&L, period P&L (1D / 1W / 1M / 1Y), portfolio value (positions + cash), cash balance, open positions count
- **Manual refresh** — click the indicator → "Refresh now"
- **Settings UI** — wallet address, panel mode (Total / 1D / 1W / 1M / 1Y / Portfolio Value), refresh interval
- **No API key required** — read-only, uses public Polymarket and Polygon RPC endpoints

## Requirements

- GNOME Shell **45, 46, 47, 48, 49, 50, or 51**
- `glib-compile-schemas` (`libglib2.0-bin` on Debian/Ubuntu, `glib2` on Fedora/Arch, `glib2-tools` on openSUSE)

## Installation

```bash
git clone https://github.com/Neolot/polymarket-pnl.git
cd polymarket-pnl
chmod +x install.sh
./install.sh
```

Then restart GNOME Shell:
- **Wayland (GNOME 45–51; default and only session on GNOME 50+):** log out and back in
- **X11 (GNOME ≤ 49):** `Alt+F2` → type `r` → Enter

### Packaging as a `.shell-extension.zip` bundle

```bash
gnome-extensions pack --force \
  --extra-source=icons \
  --schema=schemas/org.gnome.shell.extensions.polymarket-pnl.gschema.xml
```

## Configuration

Open Settings:

```bash
gnome-extensions prefs polymarket-pnl@neolot.github.com
```

Or via the **Extensions** app / **GNOME Tweaks**.

### Settings

| Setting | Description | Default |
|---|---|---|
| **Wallet Address** | Your Polymarket proxy wallet (`0x…`, click Apply to save) | *(required)* |
| **Panel Value** | What to show in the bar: Total P&L / 1D / 1W / 1M / 1Y / Portfolio Value | Total P&L |
| **Refresh Interval** | Seconds between API polls (10–3600 s) | 60 s |

## Finding your Wallet Address

Your Polymarket **proxy wallet** is the address shown in your profile URL:

```
https://polymarket.com/profile/0xYOUR_ADDRESS_HERE
```

This is NOT your MetaMask / EOA address — Polymarket creates a proxy wallet
for each user. You can also find it in the Polymarket web app under
**Portfolio → Profile**.

## Privacy & Network

This extension is **strictly read-only** and never asks for private keys, seed phrases,
or API credentials. Only your public `0x…` wallet address is sent to the following
external endpoints:

- `https://data-api.polymarket.com/v2` — positions and P&L time-series
- Public Polygon JSON-RPC endpoints (with automatic fallback) for on-chain `balanceOf` queries (`USDC.e` and `pUSD`):
  - `https://polygon-bor-rpc.publicnode.com`
  - `https://polygon.drpc.org`
  - `https://1rpc.io/matic`

Wallet addresses are redacted (`0x1234…abcd`) in error logs written to `journalctl`.

## API Details

All P&L and position data is fetched from Polymarket's public **Data API v2** (`https://data-api.polymarket.com/v2`).

P&L time-series are fetched from:

```
GET https://data-api.polymarket.com/v2/user-pnl?user={address}&interval={iv}&fidelity={f}
```

Returns `{ data: { points: [{ timestamp, economic_pnl, position_pnl, ... }] } }` where P&L values
are cumulative in **US dollars**. The extension uses `economic_pnl` (falls back to `position_pnl`)
and fetches four series:

| Series | Interval | Fidelity | Used for |
|---|---|---|---|
| 1D | `1d` | `1h` | P&L 1D |
| 1W | `1w` | `3h` | P&L 1W |
| 1M | `1m` | `1d` | P&L 1M |
| Max | `max` | `1d` | Total P&L and P&L 1Y |

**Total P&L** is the last point's value from the `max` series (cumulative all-time).

**Period P&L** (1D/1W/1M) is computed as `last − first` within that series.

**P&L 1Y** is derived from the `max` series by finding the baseline point at or before
`now − 365 days` and computing `last − baseline`. If the account history is shorter
than one year, the baseline is 0, so the 1Y figure equals Total P&L.

Note: the API does not accept `1y` or `1h` as interval values — these return an error.

Position data (positions value and open position count) is fetched with cursor pagination from:

```
GET https://data-api.polymarket.com/v2/positions?user={address}&sizeThreshold=0&limit=500
```

Liquid cash (`USDC.e` and `pUSD` balances of the proxy wallet) is queried directly on Polygon
via public JSON-RPC (`eth_call` `balanceOf`) and added to `Portfolio value`.

No authentication is required for any endpoint. Transient network/TLS resets and `429`/`5xx`
responses are retried automatically.

## Uninstall

```bash
gnome-extensions disable polymarket-pnl@neolot.github.com
rm -rf ~/.local/share/gnome-shell/extensions/polymarket-pnl@neolot.github.com
```

## Troubleshooting

**Extension doesn't appear after install:**
Make sure you restarted GNOME Shell and the extension is enabled:
```bash
gnome-extensions enable polymarket-pnl@neolot.github.com
gnome-extensions list --enabled
```

**"PM ⚠" in the panel:**
- Check wallet address format (must be `0x` + 40 hex chars)
- Check your network/VPN if Polymarket is geo-restricted in your region
- Open Looking Glass (`Alt+F2` → `lg` → Console tab) or inspect logs via `journalctl`

**Checking logs:**
```bash
journalctl -f /usr/bin/gnome-shell | grep polymarket
```

## License

Licensed under the [GNU General Public License v3.0](LICENSE).
