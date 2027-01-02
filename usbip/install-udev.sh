#!/usr/bin/env bash
# Beta test version v1.3.0
# install-udev.sh — Install printershare udev rules for USB hotplug
#
# Purpose: for bare-metal / VM hosts where systemd-udevd runs (it does NOT
# run in unprivileged LXC — there printershare-hotplug.timer polls lsusb
# instead). Installs a udev rule that calls ps-usb-bind.sh whenever a USB
# printer or a device from a known printer vendor is plugged in.
#
# Usage:        sudo usbip/install-udev.sh     (no arguments)
# Environment:  none.
# Exit codes:   0 installed; 1 not root; other non-zero if a cp/udevadm
#               step fails (set -e).
# Side effects (root required):
#   - copies ps-usb-bind.sh to /usr/local/bin/ps-usb-bind.sh (executable)
#   - copies the rules to /etc/udev/rules.d/99-printershare.rules
#   - reloads udev rules and re-triggers events for all existing devices
#
# NOTE: the source paths are resolved relative to this script's directory
# ($(dirname "$0")), but the rules and helper live in usbip/udev/; as
# written the script expects them next to itself (copy them there, or run
# it from a copy placed in usbip/udev/).
set -euo pipefail

RULES_SRC="$(dirname "$0")/99-printershare.rules"
RULES_DST="/etc/udev/rules.d/99-printershare.rules"
SCRIPT_SRC="$(dirname "$0")/ps-usb-bind.sh"
SCRIPT_DST="/usr/local/bin/ps-usb-bind.sh"

if [[ $EUID -ne 0 ]]; then
  echo "Run as root: sudo $0" >&2
  exit 1
fi

cp "$SCRIPT_SRC" "$SCRIPT_DST"
chmod +x "$SCRIPT_DST"
cp "$RULES_SRC" "$RULES_DST"
udevadm control --reload-rules
udevadm trigger

echo "[OK] printershare udev rules installed."
