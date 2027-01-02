#!/usr/bin/env bash
# ============================================================================
# printershare-button.sh — scanbd action script for PrinterShare.
#
# scanbd runs this when a mapped scanner button is pressed (see the device
# section generated on the Scan page → Scanner button, installed as
# /etc/scanbd/scanner.d/printershare.conf). It asks the portal to run the
# preset mapped to that button; the portal scans, then post-processes and
# delivers the file in the background.
#
# scanbd stops polling the scanner while this script runs, so the script
# waits for the scan to finish (the portal answers after the scan, before
# OCR) — otherwise scanbd would grab the device again mid-scan.
#
# Environment:
#   SCANBD_ACTION   set by scanbd: "printershare_<button>"
#   PRINTERSHARE_PORTAL_URL         default http://127.0.0.1:3000 (native);
#                                   Docker mode: http://127.0.0.1 (nginx)
#   PRINTERSHARE_BUTTON_TOKEN_FILE  default: the first readable of
#       /var/lib/printershare/portal-data/scanner-button.token (native)
#       /etc/printershare/scanner-button.token (copy it here in Docker mode)
#
# Exit codes: 0 scan started/finished, 1 configuration problem, 2 portal
# refused or failed (message on stderr → scanbd's log / journald).
# ============================================================================
set -euo pipefail

action="${SCANBD_ACTION:-${1:-}}"
button="${action#printershare_}"
if [[ ! "$button" =~ ^[a-z0-9][a-z0-9_-]{0,31}$ ]]; then
    echo "printershare-button: unexpected action '${action}'" >&2
    exit 1
fi

token_file="${PRINTERSHARE_BUTTON_TOKEN_FILE:-}"
if [[ -z "$token_file" ]]; then
    for f in /var/lib/printershare/portal-data/scanner-button.token /etc/printershare/scanner-button.token; do
        [[ -r "$f" ]] && { token_file="$f"; break; }
    done
fi
if [[ -z "$token_file" || ! -r "$token_file" ]]; then
    echo "printershare-button: token file not readable (open Scan → Scanner button once, see docs/scanning.md)" >&2
    exit 1
fi
token="$(tr -d '[:space:]' < "$token_file")"
url="${PRINTERSHARE_PORTAL_URL:-http://127.0.0.1:3000}/api/v1/scanner-button"

# The token goes in a header read from stdin (-H @-) so it never shows in ps.
if ! printf 'X-PrinterShare-Button-Token: %s\n' "$token" | \
    curl -fsS --max-time 600 -X POST -H @- -H 'Content-Type: application/json' \
         --data "{\"button\":\"${button}\"}" "$url"; then
    echo "printershare-button: portal request failed for button '${button}'" >&2
    exit 2
fi
echo
