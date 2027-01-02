#!/usr/bin/env bash
# ═══════════════════════════════════════════════════════════════════════════
# install-satellite.sh — install the PrinterShare SATELLITE role natively
# (Debian / Ubuntu / Raspberry Pi OS; amd64, arm64 or armhf, e.g. a
# Raspberry Pi Zero 2 W). See docs/satellite.md.
#
# A satellite needs no CUPS and no SANE: it installs Node.js, avahi-daemon
# and avahi-utils, copies the dependency-free satellite code to
# /opt/printershare-satellite, writes /etc/printershare/satellite.env
# (mode 0600) and enables printershare-satellite.service (+ a health timer).
# Tailscale must be installed and logged in to the same tailnet as the
# main PrinterShare (https://tailscale.com/download/linux).
#
# Usage (as root, from a checkout of this repository):
#   SATELLITE_MAIN_HOST=<main-tailscale-name> SATELLITE_PAIRING_TOKEN=<token> \
#     bash scripts/install-satellite.sh
# or run it without variables and answer the prompts. Re-running upgrades
# the code and keeps the existing satellite.env.
#
# Also reachable as: PRINTERSHARE_ROLE=satellite bash scripts/install-native.sh
#
# Exit codes: 0 installed; 1 not root / unsupported system / failed step.
# ═══════════════════════════════════════════════════════════════════════════
set -euo pipefail

REPO_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APP_DIR="/opt/printershare-satellite"
ENV_FILE="/etc/printershare/satellite.env"

info() { echo -e "\e[1;32m==>\e[0m $*"; }
warn() { echo -e "\e[1;33mWARN:\e[0m $*" >&2; }
die()  { echo -e "\e[1;31mERROR:\e[0m $*" >&2; exit 1; }

[[ $EUID -eq 0 ]] || die "run as root (sudo bash $0)"
command -v apt-get >/dev/null || die "apt-get not found: Debian, Ubuntu or Raspberry Pi OS required"
[[ -f "$REPO_DIR/portal/server/satellite/index.js" ]] || die "satellite code not found under $REPO_DIR/portal/server/satellite"

# ── Packages ──────────────────────────────────────────────────────────────
info "Installing Node.js, avahi-daemon and avahi-utils"
apt-get update -qq
DEBIAN_FRONTEND=noninteractive apt-get install -y -qq nodejs avahi-daemon avahi-utils >/dev/null
node_major="$(node -p 'process.versions.node.split(".")[0]')"
[[ "$node_major" -ge 18 ]] || die "Node.js $node_major is too old (need 18 or newer)"
systemctl enable --now avahi-daemon >/dev/null 2>&1 || warn "could not start avahi-daemon"

if ! command -v tailscale >/dev/null || ! tailscale status >/dev/null 2>&1; then
    warn "Tailscale is not installed or not logged in. Install it and run 'tailscale up' before the satellite can reach the main site."
fi

# ── Code ──────────────────────────────────────────────────────────────────
info "Installing the satellite to $APP_DIR"
install -d -m 755 "$APP_DIR/server"
rm -rf "$APP_DIR/server/satellite"
cp -r "$REPO_DIR/portal/server/satellite" "$APP_DIR/server/satellite"
chmod -R go-w "$APP_DIR"

# ── Configuration (kept on re-runs) ───────────────────────────────────────
install -d -m 755 /etc/printershare
if [[ ! -s "$ENV_FILE" ]]; then
    main_host="${SATELLITE_MAIN_HOST:-}"
    token="${SATELLITE_PAIRING_TOKEN:-}"
    if [[ -z "$main_host" && -r /dev/tty ]]; then
        read -r -p "Main site's Tailscale name (e.g. printershare.<tailnet>.ts.net): " main_host </dev/tty
    fi
    if [[ -z "$token" && -r /dev/tty ]]; then
        read -r -p "Pairing token (main portal → Sites → Add satellite): " token </dev/tty
    fi
    [[ "$main_host" =~ ^[A-Za-z0-9.:-]+$ ]] || die "invalid main host"
    [[ -z "$token" || "$token" =~ ^[A-Za-z0-9_-]{32,128}$ ]] || die "invalid pairing token"
    umask 077
    cat >"$ENV_FILE" <<ENV
# PrinterShare satellite settings (see docs/satellite.md for all options).
PRINTERSHARE_ROLE=satellite
SATELLITE_MAIN_HOST=$main_host
# One-time token; unused once paired (the long-lived secret lives in
# /var/lib/printershare-satellite/state.json).
SATELLITE_PAIRING_TOKEN=$token
# Suffix of the announced names, e.g. "Office Laser @ Main house".
SATELLITE_SITE_LABEL=PrinterShare
# Local printers to share back to the main site, e.g.
#   id=Study_Laser,mac=aa:bb:cc:dd:ee:ff,relay=8631
# or "auto" to share every IPP printer found on this network.
SATELLITE_SHARED_PRINTERS=
ENV
    chmod 600 "$ENV_FILE"
    info "Wrote $ENV_FILE"
else
    info "Keeping existing $ENV_FILE"
fi

# ── systemd ───────────────────────────────────────────────────────────────
info "Installing systemd units"
install -m 644 "$REPO_DIR/scripts/systemd/printershare-satellite.service"        /etc/systemd/system/
install -m 644 "$REPO_DIR/scripts/systemd/printershare-satellite-health.service" /etc/systemd/system/
install -m 644 "$REPO_DIR/scripts/systemd/printershare-satellite-health.timer"   /etc/systemd/system/
systemctl daemon-reload
systemctl enable printershare-satellite.service printershare-satellite-health.timer >/dev/null
systemctl restart printershare-satellite.service
systemctl start printershare-satellite-health.timer

ip4="$(hostname -I 2>/dev/null | awk '{print $1}')"
info "Done. Status page: http://${ip4:-<this-box>}:8088/  (logs: journalctl -u printershare-satellite -f)"
