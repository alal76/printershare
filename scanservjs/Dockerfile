# Beta test version v1.3.0
# ============================================================================
# scanservjs/Dockerfile — web scanning UI (legacy Docker mode).
#
# Extends the upstream sbs20/scanservjs image (pinned by digest so rebuilds
# are reproducible; bump the digest deliberately) with:
#   - sane-airscan: eSCL/WSD network scanners and ipp-usb eSCL endpoints
#   - rclone: cloud upload of finished scans (scan-save-upload.sh)
#   - a cont-init script that configures SANE for attached USB scanners
#
# Runtime expectations (docker-compose.yml): /dev/bus/usb bind-mounted plus
# device_cgroup_rules 'c 189:* rmw' for USB scanners, cap_add NET_ADMIN,
# no-new-privileges, the scans directory at /app/data/output, the
# rclone-config volume at /root/.config/rclone, scanservjs/config.js and
# device-quirks.json mounted read-only, RCLONE_GDRIVE_REMOTE /
# RCLONE_ONEDRIVE_REMOTE env. The upstream image serves the UI on 8080.
# ============================================================================
# sbs20/scanservjs 3.3.0 (tags latest / 3 / 3.3 / 3.3.0)
FROM sbs20/scanservjs@sha256:7a0c0dfd546f483c2fe8c5ccdcd8fc96301a41fb0d4309747fc8268108defb6a

LABEL description="Scanservjs web scanner UI with AirScan/eSCL support and rclone cloud upload"

# rclone release fetched from GitHub below (pinned version, per-arch zip).
ENV RCLONE_VERSION=v1.67.0

RUN set -eux; \
    ARCH="$(uname -m)"; \
    case "$ARCH" in \
        x86_64)  RCLONE_ARCH="amd64"   ;; \
        aarch64) RCLONE_ARCH="arm64"   ;; \
        armv7l)  RCLONE_ARCH="arm-v7"  ;; \
        *)       echo "Unsupported arch: $ARCH" >&2; exit 1 ;; \
    esac; \
    apt-get update -qq && \
    apt-get install -y --no-install-recommends \
        unzip curl \
        sane-airscan \
        && \
    curl -fsSL \
        "https://github.com/rclone/rclone/releases/download/${RCLONE_VERSION}/rclone-${RCLONE_VERSION}-linux-${RCLONE_ARCH}.zip" \
        -o /tmp/rclone.zip && \
    unzip -q /tmp/rclone.zip -d /tmp/rclone_extract && \
    mv "/tmp/rclone_extract/rclone-${RCLONE_VERSION}-linux-${RCLONE_ARCH}/rclone" \
       /usr/local/bin/rclone && \
    chmod 755 /usr/local/bin/rclone && \
    rm -rf /tmp/rclone.zip /tmp/rclone_extract && \
    apt-get clean && rm -rf /var/lib/apt/lists/*

# Post-scan hook: saves/uploads each finished scan (see the script header).
COPY scripts/scan-save-upload.sh /usr/local/bin/scan-save-upload.sh

RUN chmod 755 /usr/local/bin/scan-save-upload.sh && \
    mkdir -p /app/data/output

# ── Generic SANE USB backend initialisation ────────────────────────
# Installs a cont-init.d startup script (s6-overlay) that auto-configures
# SANE backends at container boot based on whatever USB devices are attached,
# using the device-quirks.json catalogue (mounted as /app/device-quirks.json).
# No per-model hardcodes here — add new devices to device-quirks.json instead.
COPY scripts/sane-usb-init.sh /etc/cont-init.d/01-sane-usb-init
RUN chmod 755 /etc/cont-init.d/01-sane-usb-init
