#!/usr/bin/env bash
# ─────────────────────────────────────────────────────────────────────────────
#  Polymarket P&L — GNOME Shell Extension Installer
#  Supports GNOME 45–51
# ─────────────────────────────────────────────────────────────────────────────

set -euo pipefail

UUID="polymarket-pnl@neolot.github.com"
EXT_DIR="${HOME}/.local/share/gnome-shell/extensions/${UUID}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# ── Colors ───────────────────────────────────────────────────────────────────
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
NC='\033[0m'

info()    { echo -e "${GREEN}[✓]${NC} $*"; }
warn()    { echo -e "${YELLOW}[!]${NC} $*"; }
error()   { echo -e "${RED}[✗]${NC} $*" >&2; exit 1; }

# ── Check GNOME Shell ────────────────────────────────────────────────────────
if ! command -v gnome-shell &>/dev/null; then
    error "gnome-shell not found. Are you running GNOME?"
fi

GNOME_VER=$(gnome-shell --version | awk '{print $3}' | cut -d. -f1)
info "Detected GNOME Shell ${GNOME_VER}"

if [[ "${GNOME_VER}" =~ ^[0-9]+$ && "${GNOME_VER}" -lt 45 ]]; then
    warn "This extension requires GNOME 45+. Proceeding anyway…"
fi

# ── Check dependencies ───────────────────────────────────────────────────────
if ! command -v glib-compile-schemas &>/dev/null; then
    error "glib-compile-schemas not found. Install it first:
  Debian / Ubuntu: sudo apt install libglib2.0-bin
  Fedora / RHEL:   sudo dnf install glib2
  Arch Linux:      sudo pacman -S glib2
  openSUSE:        sudo zypper install glib2-tools"
fi

# ── Copy extension files ─────────────────────────────────────────────────────
info "Installing to: ${EXT_DIR}"
mkdir -p "${EXT_DIR}/schemas" "${EXT_DIR}/icons"

for f in metadata.json extension.js prefs.js stylesheet.css; do
    cp "${SCRIPT_DIR}/${f}" "${EXT_DIR}/${f}"
    info "  Copied ${f}"
done

cp "${SCRIPT_DIR}/icons/"*.svg "${EXT_DIR}/icons/"
info "  Copied icons"

cp "${SCRIPT_DIR}/schemas/"*.xml "${EXT_DIR}/schemas/"
info "  Copied GSettings schema"

# ── Compile GSettings schema ─────────────────────────────────────────────────
glib-compile-schemas "${EXT_DIR}/schemas/"
info "Schema compiled successfully"

# ── Enable the extension ─────────────────────────────────────────────────────
if command -v gnome-extensions &>/dev/null; then
    if gnome-extensions enable "${UUID}" 2>/dev/null; then
        info "Extension enabled via gnome-extensions CLI"
    else
        warn "Could not enable yet — restart GNOME Shell first, then run:"
        echo "    gnome-extensions enable ${UUID}"
    fi
else
    warn "gnome-extensions CLI not found. Enable manually in the Extensions app."
fi

# ── Done ─────────────────────────────────────────────────────────────────────
echo ""
echo -e "${GREEN}═══════════════════════════════════════════════════════${NC}"
echo -e "${GREEN}  Polymarket P&L extension installed successfully!     ${NC}"
echo -e "${GREEN}═══════════════════════════════════════════════════════${NC}"
echo ""
echo "  Next steps:"
echo "  1. Restart GNOME Shell:"
echo "     • Wayland (GNOME 45–51): log out and back in"
echo "     • X11 (GNOME ≤ 49):      Alt+F2 → type 'r' → Enter"
echo ""
echo "  2. Open extension settings:"
echo "     gnome-extensions prefs ${UUID}"
echo "     — or use the Extensions app / GNOME Tweaks"
echo ""
echo "  3. Enter your Polymarket proxy wallet address (0x…) and click Apply"
echo ""
