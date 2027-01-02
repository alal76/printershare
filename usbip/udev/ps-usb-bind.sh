#!/usr/bin/env bash
# Beta test version v1.3.0
# ps-usb-bind.sh — Called by udev when a USB device is attached.
# Logs the event; real binding is handled by ipp-usb inside Docker.
#
# Usage:        ps-usb-bind.sh <kernel-devname>   (udev passes %k)
# Environment:  none (udev runs RUN+= programs with a minimal environment).
# Exit codes:   0 normally (the portal notification never fails the rule);
#               non-zero only if the log file cannot be written.
# Side effects: appends to /var/log/printershare-usb.log (root, as udev
#               runs it), POSTs {"device": "<name>"} to the portal on
#               localhost:3000 with a 3 s timeout.
# Notes:
#   - udev kills long-running RUN+= programs, hence the short timeout.
#   - DEVNAME comes from the kernel (e.g. "1-1.4"), so embedding it in the
#     JSON string is safe in practice.
#   - The portal currently has no /api/v1/system/usb-event route, so the
#     POST is a harmless no-op (error response, ignored) until one is added.
set -euo pipefail

DEVNAME="${1:-unknown}"
LOG="/var/log/printershare-usb.log"

echo "$(date -Iseconds) USB device attached: $DEVNAME" >> "$LOG"

# Notify the portal (non-blocking)
curl -sf --max-time 3 -X POST http://localhost:3000/api/v1/system/usb-event \
  -H 'Content-Type: application/json' \
  -d "{\"device\": \"$DEVNAME\"}" || true
