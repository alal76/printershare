#!/bin/bash
# Beta test version v1.3.0
# ═══════════════════════════════════════════════════════════════════════════
# install-native.sh — full bare-metal install on Ubuntu 22.04+ (no Docker, no Compose)
#
# Installs: CUPS, SANE+saned, Scanservjs (Node.js), rclone,
#           Samba, NFS server, Nginx
#
# Usage: sudo bash scripts/install-native.sh
#   Run from a checkout of the repo: every config file it installs is taken
#   from paths relative to this script ($(dirname "$0")/..).
#
# Environment overrides (all optional; random values are generated otherwise):
#   SAMBA_USER=scanner              Samba account for the [Scans] share
#   SAMBA_PASS=<secret>             its password (openssl rand -hex 12)
#   PORTAL_PASS=<secret>            initial portal admin password
#   PORTAL_SECRET=<secret>          portal session secret (rand -hex 32)
#   PORTAL_ENV=/etc/printershare/portal.env   where portal settings are kept
#
# What it installs / changes (root required):
#   - apt packages: CUPS + drivers (gutenprint, hplip, foomatic), avahi,
#     SANE + ImageMagick (PDF policy fixed via fix-imagemagick-policy.sh),
#     Samba, nfs-kernel-server, Nginx, Node.js (NodeSource, if node < 18)
#   - scanservjs cloned into /opt/scanservjs + scanservjs.service (port 8080)
#   - rclone binary in /usr/local/bin and scan-save-upload.sh hook
#   - scans dir /srv/printershare/scans (mode 777), drivers dir
#     /var/lib/printershare/drivers, backups in /var/backups/printershare
#   - systemd timers: printershare-hotplug, -scan-purge, -backup, -doctor
#   - logrotate + journald retention drop-ins
#   - /etc/cups/cupsd.conf (overwritten from cups/cupsd.conf) and a
#     cups.service.d drop-in ordering CUPS after avahi
#   - saned: appends 0.0.0.0/0 to /etc/sane.d/saned.conf (any client)
#   - Samba user + a [Scans] share appended to /etc/samba/smb.conf
#   - NFS server enabled with NO exports (the portal's Security step adds a
#     restricted export later)
#   - Nginx site "printershare" (replaces the default site)
#   - ufw rules for 80, 631, 445, 139, 2049, 111 (only if ufw exists)
#   - /etc/printershare/portal.env defaults (PORTAL_AUTH/USER/PASS/SECRET,
#     SCANS_RETENTION_DAYS, LOG_LEVEL)
#
# Idempotency: mostly safe to re-run — package installs, `install`, timers
# and portal.env keys (only added when missing) converge. Exceptions: the
# [Scans] block is appended to smb.conf again on every run, cupsd.conf and
# the Nginx site are overwritten, and the Samba password is reset to a new
# random value unless SAMBA_PASS is given.
#
# NOTE: this script does not install or start the portal (Node/Express app)
# itself; it only prepares portal.env for it.
# ═══════════════════════════════════════════════════════════════════════════
set -euo pipefail
[[ $EUID -ne 0 ]] && { echo "Run as root: sudo bash $0"; exit 1; }

SCANS_DIR="/srv/printershare/scans"
NODE_VERSION="20"
RCLONE_VERSION="v1.67.0"
SCANSERVJS_DIR="/opt/scanservjs"

info()  { echo -e "\e[1;32m==>\e[0m $*"; }
warn()  { echo -e "\e[1;33mWARN:\e[0m $*"; }
die()   { echo -e "\e[1;31mERROR:\e[0m $*" >&2; exit 1; }

# ── System packages ──────────────────────────────────────────────────────
info "Updating packages..."
apt-get update -qq

info "Installing CUPS..."
apt-get install -y --no-install-recommends \
    cups cups-bsd cups-filters cups-pdf \
    foomatic-db foomatic-db-compressed-ppds foomatic-db-engine \
    printer-driver-gutenprint hplip \
    avahi-daemon avahi-utils dbus libnss-mdns

info "Installing SANE..."
apt-get install -y --no-install-recommends sane-utils libsane-dev imagemagick
# scanservjs PDF output needs ImageMagick's "@file" input + PDF coder
bash "$(dirname "$0")/fix-imagemagick-policy.sh"

info "Installing Samba..."
apt-get install -y --no-install-recommends samba samba-common-bin

info "Installing NFS server..."
apt-get install -y --no-install-recommends nfs-kernel-server

info "Installing Nginx..."
apt-get install -y --no-install-recommends nginx

apt-get install -y --no-install-recommends curl ca-certificates unzip git

# ── Node.js ──────────────────────────────────────────────────────────────
if ! command -v node &>/dev/null || \
   [[ "$(node -e 'process.stdout.write(process.version.split(".")[0].replace("v",""))')" -lt 18 ]]; then
    info "Installing Node.js ${NODE_VERSION} via NodeSource..."
    curl -fsSL "https://deb.nodesource.com/setup_${NODE_VERSION}.x" | bash -
    apt-get install -y nodejs
fi
info "Node: $(node --version)"

# ── Scanservjs ───────────────────────────────────────────────────────────
info "Installing Scanservjs..."
if [[ ! -d "$SCANSERVJS_DIR" ]]; then
    git clone --branch release --depth 1 \
        https://github.com/sbs20/scanservjs.git "$SCANSERVJS_DIR"
fi
pushd "$SCANSERVJS_DIR" > /dev/null
npm install --omit=dev --silent
popd > /dev/null

mkdir -p "$SCANS_DIR" && chmod 777 "$SCANS_DIR"
# Optional vendor driver files for the portal's Drivers & setup page
# (<queue>/<os>/<file>, see docs/drivers-and-setup.md).
mkdir -p /var/lib/printershare/drivers

[[ ! -f "${SCANSERVJS_DIR}/config/config.js" ]] && \
    cp "$(dirname "$0")/../scanservjs/config.js" "${SCANSERVJS_DIR}/config/config.js"

# ── rclone ───────────────────────────────────────────────────────────────
if ! command -v rclone &>/dev/null; then
    info "Installing rclone ${RCLONE_VERSION}..."
    ARCH="$(uname -m)"
    case "$ARCH" in
        x86_64)  RCLONE_ARCH="amd64"  ;;
        aarch64) RCLONE_ARCH="arm64"  ;;
        armv7l)  RCLONE_ARCH="arm-v7" ;;
        *)       die "Unsupported arch: $ARCH" ;;
    esac
    curl -fsSL \
        "https://github.com/rclone/rclone/releases/download/${RCLONE_VERSION}/rclone-${RCLONE_VERSION}-linux-${RCLONE_ARCH}.zip" \
        -o /tmp/rclone.zip
    unzip -q /tmp/rclone.zip -d /tmp/rclone_extract
    install -o root -g root -m 755 \
        "/tmp/rclone_extract/rclone-${RCLONE_VERSION}-linux-${RCLONE_ARCH}/rclone" \
        /usr/local/bin/rclone
    rm -rf /tmp/rclone.zip /tmp/rclone_extract
else
    info "rclone already installed: $(rclone --version | head -1)"
fi

install -o root -g root -m 755 \
    "$(dirname "$0")/../scanservjs/scripts/scan-save-upload.sh" \
    /usr/local/bin/scan-save-upload.sh

# ── USB hotplug driver detection ────────────────────────────────────────
# Polls (every 20s) for USB device-set changes and re-runs the
# device-quirks catalogue against them, so a printer/scanner swapped in
# after this install gets its driver installed automatically instead of
# needing a re-run of this script. A systemd timer is used instead of a
# udev rule so the same mechanism also works inside an unprivileged
# Proxmox LXC container (see scripts/proxmox/install.sh), where
# systemd-udevd cannot run because /sys is not writable.
info "Installing USB hotplug driver detection..."
install -o root -g root -m 755 \
    "$(dirname "$0")/printershare-hotplug.sh" \
    /usr/local/bin/printershare-hotplug.sh
install -o root -g root -m 644 \
    "$(dirname "$0")/systemd/printershare-hotplug.service" \
    /etc/systemd/system/printershare-hotplug.service
install -o root -g root -m 644 \
    "$(dirname "$0")/systemd/printershare-hotplug.timer" \
    /etc/systemd/system/printershare-hotplug.timer
systemctl daemon-reload
systemctl enable --now printershare-hotplug.timer

# ── Scan retention purge ─────────────────────────────────────────────────
# Daily timer that deletes scan files older than SCANS_RETENTION_DAYS
# (default 14, configurable from the portal's Settings page).
info "Installing scan retention purge timer..."
install -o root -g root -m 755 \
    "$(dirname "$0")/scan-purge.sh" \
    /usr/local/bin/printershare-scan-purge.sh
install -o root -g root -m 644 \
    "$(dirname "$0")/systemd/printershare-scan-purge.service" \
    /etc/systemd/system/printershare-scan-purge.service
install -o root -g root -m 644 \
    "$(dirname "$0")/systemd/printershare-scan-purge.timer" \
    /etc/systemd/system/printershare-scan-purge.timer
systemctl daemon-reload
systemctl enable --now printershare-scan-purge.timer

# ── Scheduled backups ─────────────────────────────────────────────────────
# Weekly config/state backup to /var/backups/printershare, pruned after 30
# days. scripts/restore.sh is installed alongside for recovery — untested
# backups aren't real backups, so it's a first-class part of this install,
# not an afterthought.
info "Installing scheduled backup timer..."
mkdir -p /var/backups/printershare
install -o root -g root -m 755 \
    "$(dirname "$0")/backup.sh" \
    /usr/local/bin/printershare-backup.sh
install -o root -g root -m 755 \
    "$(dirname "$0")/restore.sh" \
    /usr/local/bin/printershare-restore.sh
install -o root -g root -m 644 \
    "$(dirname "$0")/systemd/printershare-backup.service" \
    /etc/systemd/system/printershare-backup.service
install -o root -g root -m 644 \
    "$(dirname "$0")/systemd/printershare-backup.timer" \
    /etc/systemd/system/printershare-backup.timer
systemctl daemon-reload
systemctl enable --now printershare-backup.timer

# ── Log rotation + journal retention ─────────────────────────────────────
info "Configuring log rotation..."
install -o root -g root -m 644 \
    "$(dirname "$0")/logrotate/printershare" \
    /etc/logrotate.d/printershare
mkdir -p /etc/systemd/journald.conf.d
install -o root -g root -m 644 \
    "$(dirname "$0")/systemd/journald-printershare.conf" \
    /etc/systemd/journald.conf.d/printershare.conf
systemctl restart systemd-journald

# ── CUPS ─────────────────────────────────────────────────────────────────
info "Configuring CUPS..."
cp "$(dirname "$0")/../cups/cupsd.conf" /etc/cups/cupsd.conf

# cups.service ships with no ordering dependency on avahi-daemon.service,
# so at boot both can start in parallel with no guarantee which comes up
# first. CUPS registers its AirPrint/IPP DNS-SD records with avahi once at
# startup and does not retry — losing that race leaves the printer
# undiscoverable (iOS/macOS AirPrint, Windows/Android IPP-Everywhere) until
# something manually restarts cups.
mkdir -p /etc/systemd/system/cups.service.d
install -o root -g root -m 644 \
    "$(dirname "$0")/systemd/cups.service.d/avahi-order.conf" \
    /etc/systemd/system/cups.service.d/avahi-order.conf
systemctl daemon-reload

systemctl enable --now cups && systemctl restart cups

# ── SANE daemon ──────────────────────────────────────────────────────────
info "Configuring saned..."
grep -q "0.0.0.0/0" /etc/sane.d/saned.conf 2>/dev/null || \
    echo "0.0.0.0/0" >> /etc/sane.d/saned.conf
systemctl enable --now saned.socket 2>/dev/null || \
    systemctl enable --now saned 2>/dev/null || \
    warn "saned service not found — start manually"

# Generate secure random credentials on first install (override via env vars).
SAMBA_USER="${SAMBA_USER:-scanner}"
SAMBA_PASS="${SAMBA_PASS:-$(openssl rand -hex 12)}"
PORTAL_PASS="${PORTAL_PASS:-$(openssl rand -hex 12)}"
PORTAL_SECRET="${PORTAL_SECRET:-$(openssl rand -hex 32)}"

# ── Samba ─────────────────────────────────────────────────────────────────
info "Configuring Samba..."
id "$SAMBA_USER" &>/dev/null || useradd -r -s /usr/sbin/nologin "$SAMBA_USER"
printf "%s\n%s\n" "$SAMBA_PASS" "$SAMBA_PASS" | smbpasswd -a -s "$SAMBA_USER"

cat >> /etc/samba/smb.conf <<SMBCONF

[Scans]
   comment      = Scanned Documents
   path         = ${SCANS_DIR}
   valid users  = ${SAMBA_USER}
   read only    = no
   browsable    = yes
   create mask  = 0666
   directory mask = 0777
SMBCONF
systemctl enable --now smbd nmbd && systemctl restart smbd nmbd

# ── NFS ───────────────────────────────────────────────────────────────────
# Default deny: the NFS server is installed but nothing is exported until
# NFS is explicitly enabled in the portal's Security wizard (which writes a
# managed, network-restricted, read-only-by-default block to /etc/exports).
info "Configuring NFS (no exports until enabled in the Security wizard)..."
systemctl enable --now nfs-kernel-server || true

# ── Nginx ─────────────────────────────────────────────────────────────────
info "Configuring Nginx..."
cp "$(dirname "$0")/../nginx/nginx.conf" /etc/nginx/sites-available/printershare
ln -sf /etc/nginx/sites-available/printershare /etc/nginx/sites-enabled/printershare
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl enable --now nginx && systemctl reload nginx

# ── Self-check / self-repair (printershare-doctor) ───────────────────────────
# Every 2 min: detects printer/scanner switched off or disconnected, disabled
# CUPS queues, stuck jobs, broken SANE XML configs, scanner stuck "busy",
# ImageMagick policy blocking scan-to-PDF, portal download failures, crashed
# services — fixes what is safe to fix and reports the rest to the portal
# (/api/v1/health → top bar) and journald. Optional alert webhook:
#   echo 'PRINTERSHARE_ALERT_WEBHOOK=https://…' > /etc/printershare/doctor.env
info "Installing printershare-doctor self-check timer..."
install -o root -g root -m 755 \
    "$(dirname "$0")/printershare-doctor.sh" \
    /usr/local/bin/printershare-doctor.sh
install -o root -g root -m 644 \
    "$(dirname "$0")/systemd/printershare-doctor.service" \
    /etc/systemd/system/printershare-doctor.service
install -o root -g root -m 644 \
    "$(dirname "$0")/systemd/printershare-doctor.timer" \
    /etc/systemd/system/printershare-doctor.timer
systemctl daemon-reload
mkdir -p /etc/printershare
grep -qs '^PRINTERSHARE_REPO_DIR=' /etc/printershare/doctor.env || \
    echo "PRINTERSHARE_REPO_DIR=$(cd "$(dirname "$0")/.." && pwd)" >> /etc/printershare/doctor.env
systemctl enable --now printershare-doctor.timer

# ── Scanservjs systemd service ────────────────────────────────────────────
info "Creating scanservjs service..."
cat > /etc/systemd/system/scanservjs.service <<UNIT
[Unit]
Description=Scanservjs Web Scanner UI
After=network.target

[Service]
Type=simple
WorkingDirectory=${SCANSERVJS_DIR}
ExecStart=$(command -v node) src/server.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production
Environment=PORT=8080
User=root

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload && systemctl enable --now scanservjs

# ── Firewall ──────────────────────────────────────────────────────────────
if command -v ufw &>/dev/null; then
    info "Opening firewall ports..."
    for rule in "80/tcp:Nginx" "631/tcp:CUPS" "445/tcp:Samba" "139/tcp:Samba" "2049/tcp:NFS" "111/tcp:NFS" "111/udp:NFS"; do
        port="${rule%%:*}"
        label="${rule##*:}"
        ufw allow "$port" comment "$label" || true
    done
fi

SERVER_IP="$(hostname -I | awk '{print $1}')"

# Write portal env file with generated secrets (idempotent).
PORTAL_ENV="${PORTAL_ENV:-/etc/printershare/portal.env}"
mkdir -p "$(dirname "$PORTAL_ENV")"
[ -f "$PORTAL_ENV" ] || : >"$PORTAL_ENV"
_env_set_default() {
    local key="$1" val="$2"
    grep -q "^${key}=" "$PORTAL_ENV" || echo "${key}=${val}" >>"$PORTAL_ENV"
}
_env_set_default PORTAL_AUTH   "true"
_env_set_default PORTAL_USER   "admin"
_env_set_default PORTAL_PASS   "$PORTAL_PASS"
_env_set_default PORTAL_SECRET "$PORTAL_SECRET"
_env_set_default SCANS_RETENTION_DAYS "14"
_env_set_default LOG_LEVEL     "info"
PORTAL_PASS_SHOW="$(grep '^PORTAL_PASS=' "$PORTAL_ENV" | cut -d= -f2-)"
PORTAL_USER_SHOW="$(grep '^PORTAL_USER=' "$PORTAL_ENV" | cut -d= -f2-)"

cat <<EOF

════════════════════════════════════════════════════
INSTALL COMPLETE  —  ${SERVER_IP}
════════════════════════════════════════════════════
 Scanner UI  : http://${SERVER_IP}/
 CUPS admin  : http://${SERVER_IP}:631/
 Samba share : \\\\${SERVER_IP}\\Scans  (${SAMBA_USER} / ${SAMBA_PASS})
 NFS mount   : ${SERVER_IP}:/srv/printershare/scans
 Portal auth : user=${PORTAL_USER_SHOW}  pass=${PORTAL_PASS_SHOW}
               (auth enabled — you will be prompted to set a new password on first login)

Optional: sudo bash scripts/setup-rclone.sh
Optional: sudo bash scripts/install-usbip-server.sh
════════════════════════════════════════════════════
EOF
