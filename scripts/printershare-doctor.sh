#!/usr/bin/env bash
# ============================================================================
# printershare-doctor.sh — periodic self-check + self-repair for the native
# (Proxmox LXC / bare-metal) PrinterShare install.
#
# Every failure mode below has actually happened on a deployed box; each
# check detects it, applies the safe fix when there is one, re-checks, and
# records the outcome:
#
#   services        cups / scanservjs / airsane / portal / nginx not running
#                   (airsane segfaults on start now and then)   → restart
#   printer_usb     USB printer switched off / cable pulled (any make: USB
#                   printer class 07)                           → report
#   printer_network network printer queue unreachable           → report
#   scanner_usb     USB scanner switched off / disconnected     → report
#   cups_queues     queue disabled/paused by a backend error    → cupsenable
#                   job stuck > STUCK_MIN while printer present → restart cups
#   sane_config     XML backend config (Samsung smfp.conf) made unparsable
#                   by text appended after the root element     → trim + backup
#   scanner_detect  USB scanner attached but SANE can't see it  → re-run
#                   apply-device-quirks.sh, then re-check
#   scanner_busy    scanner stuck "Device busy" with no scan running (a scan
#                   killed mid-way)                             → USB reset
#                   (rate-limited); if still busy → tell the user to
#                   power-cycle the printer
#   pdf_pipeline    ImageMagick policy blocks `convert @- x.pdf` (what
#                   scanservjs runs)                            → relax policy
#   portal_download a scan named like scanservjs names it ("scan_… HH.MM.SS.pdf",
#                   with a space) can't be downloaded via the portal
#                                                               → restart
#                   portal once, else report (code bug)
#   disk            scans directory almost full                 → report
#
# Safety: disruptive fixes (service restarts, USB reset) are skipped while a
# scan is running (scanimage process alive) — restarting scanservjs mid-scan
# is exactly what wedges the scanner in "Device busy".
#
# Output: journald (tag printershare-doctor), a JSON status file read by the
# portal's /api/v1/health, and an optional webhook on state changes.
#
# Usage: printershare-doctor.sh [--dry-run] [--json]
#   --dry-run  detect only, never change anything
#   --json     print the status JSON to stdout when done
# Env: PRINTERSHARE_REPO_DIR (default /opt/printershare)
#      PRINTERSHARE_ALERT_WEBHOOK  optional URL; POSTed the status JSON when
#                                  the overall state or any check changes
#      SCANS_PATH, PORTAL_PORT, SCANSERVJS_URL (defaults match the installer)
#      DOCTOR_STUCK_JOB_MIN  minutes before a queued job counts as stuck (15)
#      /etc/printershare/portal.env is sourced first, so values set there
#      (SCANS_PATH, PORT, ...) apply unless already exported.
#
# Exit codes:
#   0 — run completed (check failures are reported in the JSON, not via the
#       exit code), or another instance holds the lock (skipped silently)
#   2 — unknown command-line option
#   (no `set -e`: individual check failures must not abort the run)
#
# Side effects (runs as root from printershare-doctor.timer):
#   - writes /var/lib/printershare/doctor.json (+ doctor-usb-reset.stamp,
#     doctor-known-scanners.txt) and takes /run/printershare-doctor.lock
#   - may restart cups / scanservjs / airsane / printershare-portal / nginx,
#     cupsenable/cupsaccept queues, rewrite a broken /etc/sane.d/*.conf
#     (backup *.pre-doctor), send USBDEVFS_RESET to the scanner, run
#     apply-device-quirks.sh and fix-imagemagick-policy.sh
#   - briefly creates a probe PDF in SCANS_PATH (removed again)
#   - with --dry-run none of the above repairs happen and doctor.json is
#     not written
# ============================================================================
set -uo pipefail

REPO_DIR="${PRINTERSHARE_REPO_DIR:-/opt/printershare}"
STATE_DIR="/var/lib/printershare"
STATUS_FILE="$STATE_DIR/doctor.json"
RESET_STAMP="$STATE_DIR/doctor-usb-reset.stamp"
LOCK_FILE="/run/printershare-doctor.lock"
LOG_TAG="printershare-doctor"
[[ -f /etc/printershare/portal.env ]] && set -a && . /etc/printershare/portal.env 2>/dev/null && set +a
SCANS_PATH="${SCANS_PATH:-/srv/printershare/scans}"
PORTAL_PORT="${PORTAL_PORT:-${PORT:-3000}}"
SCANSERVJS_URL="${SCANSERVJS_URL:-http://127.0.0.1:8080}"
QUIRKS_JSON="$REPO_DIR/portal/server/data/device-quirks.json"
STUCK_MIN="${DOCTOR_STUCK_JOB_MIN:-15}"
USB_RESET_COOLDOWN_S=1800
DRY=0; JSON_OUT=0
for a in "$@"; do
    case "$a" in
        --dry-run) DRY=1 ;;
        --json) JSON_OUT=1 ;;
        *) echo "unknown option: $a" >&2; exit 2 ;;
    esac
done

mkdir -p "$STATE_DIR"
# Single-instance guard: fd 9 holds a non-blocking flock for the whole run;
# a second timer tick while a slow run (scanimage -L can take ~90 s) is
# still going just exits.
exec 9>"$LOCK_FILE"
flock -n 9 || exit 0

# record(): append one check result; non-ok results are also logged.
# fix(): wrapper for every repair command so --dry-run can veto it
#        (returns 1 = "not fixed" under --dry-run).
RESULTS=()   # lines: id<TAB>status<TAB>message   status: ok|fixed|warn|fail|skip
log()    { logger -t "$LOG_TAG" "$*" 2>/dev/null || true; echo "$*"; }
record() { RESULTS+=("$1"$'\t'"$2"$'\t'"${3//$'\t'/ }"); [[ "$2" != ok && "$2" != skip && "$2" != offline ]] && log "[$1] $2: $3"; return 0; }
fix()    { [[ "$DRY" == 1 ]] && return 1; "$@"; }   # run a repair unless --dry-run
scan_running() { pgrep -x scanimage >/dev/null 2>&1; }
unit_known()   { systemctl list-unit-files "$1.service" --no-legend 2>/dev/null | grep -q .; }

# ---------------------------------------------------------------- services
check_services() {
    local down=() fixed=() failed=() u
    for u in cups scanservjs airsane printershare-portal nginx; do
        unit_known "$u" || continue
        systemctl is-enabled -q "$u" 2>/dev/null || continue
        systemctl is-active -q "$u" && continue
        down+=("$u")
    done
    [[ ${#down[@]} -eq 0 ]] && { record services ok "all enabled services running"; return; }
    for u in "${down[@]}"; do
        if [[ "$u" == scanservjs || "$u" == airsane ]] && scan_running; then
            failed+=("$u(scan running, not restarted)"); continue
        fi
        if fix systemctl restart "$u" && sleep 3 && systemctl is-active -q "$u"; then fixed+=("$u"); else failed+=("$u"); fi
    done
    if [[ ${#failed[@]} -eq 0 ]]; then record services fixed "restarted: ${fixed[*]}"
    else record services fail "not running: ${failed[*]}${fixed:+; restarted: ${fixed[*]}}"; fi
}

# ---------------------------------------------------------------- USB helpers
# Everything here is vendor-neutral: USB printer class 07 for printers,
# `sane-find-scanner` / `scanimage -L` for scanners. The device-quirks
# catalogue is only used as an extra hint when it knows the device.
usb_ids() { lsusb 2>/dev/null | grep -oE 'ID [0-9a-fA-F]{4}:[0-9a-fA-F]{4}' | cut -c4- | tr 'A-F' 'a-f' | sort -u; }
usb_printer_present() {
    lsusb -v 2>/dev/null | grep -qE 'bInterfaceClass +7 ' && return 0          # USB printer class
    [[ -f "$QUIRKS_JSON" ]] || return 1
    local id; for id in $(usb_ids); do jq -e --arg id "$id" '.devices[$id].print' "$QUIRKS_JSON" >/dev/null 2>&1 && return 0; done
    return 1
}
usb_scanner_ids() {  # vid:pid of attached USB devices SANE considers possible scanners (+ catalogued scanners)
    { command -v sane-find-scanner >/dev/null && timeout 30 sane-find-scanner -q 2>/dev/null \
        | sed -nE 's/.*vendor=0x([0-9a-fA-F]{4}).*product=0x([0-9a-fA-F]{4}).*/\1:\2/p'
      [[ -f "$QUIRKS_JSON" ]] && for id in $(usb_ids); do
        jq -e --arg id "$id" '(.devices[$id].scan.sane_backend // "") != ""' "$QUIRKS_JSON" >/dev/null 2>&1 && echo "$id"; done
    } | tr 'A-F' 'a-f' | sort -u
}
dev_name() {  # friendly name for vid:pid: catalogue → lsusb description → id
    local n=""; [[ -f "$QUIRKS_JSON" ]] && n="$(jq -r --arg id "$1" '.devices[$id].name // empty' "$QUIRKS_JSON" 2>/dev/null)"
    [[ -z "$n" ]] && n="$(lsusb -d "$1" 2>/dev/null | head -1 | sed -E 's/.*ID [0-9a-f:]+ //')"
    echo "${n:-$1}"
}
SANE_LIST=""
sane_list()   { SANE_LIST="$(timeout 90 scanimage -L 2>/dev/null || true)"; }
local_sane_devices() {  # SANE device names that are local hardware (not eSCL/AirScan/network re-exports)
    grep -oE "device \`[^']+'" <<<"$SANE_LIST" | sed -E "s/^device \`//; s/'$//" \
        | grep -viE '^(airscan|escl|net|airsane):' || true
}

# ---------------------------------------------------------------- printers
KNOWN_SCANNERS="$STATE_DIR/doctor-known-scanners.txt"   # USB scanners confirmed by SANE earlier
usb_queues() { lpstat -v 2>/dev/null | sed -n 's/^device for \([^:]*\): usb:.*/\1/p'; }
check_printer_usb() {
    local queued queues; queued="$(lpstat -o 2>/dev/null | wc -l)"; queues="$(usb_queues | paste -sd, -)"
    if [[ -z "$queues" ]]; then record printer_usb ok "no USB printer queue configured"
    elif usb_printer_present; then record printer_usb ok "USB printer attached (queue: $queues)"
    elif [[ "$queued" -gt 0 ]]; then
        record printer_usb fail "printer switched off or disconnected — $queued job(s) waiting; switch it on / check the USB cable"
    else
        record printer_usb offline "printer switched off or disconnected (queue $queues) — jobs will wait until it is back"
    fi
}

check_printer_network() {  # queues pointing at a network printer: is its port reachable?
    local line q uri host port down=() up=0
    while read -r line; do
        q="$(sed -E 's/^device for ([^:]+): .*/\1/' <<<"$line")"; uri="${line#*: }"
        host="$(sed -nE 's#^(ipps?|https?|socket|lpd)://([^/:@]+@)?(\[[^]]+\]|[^/:]+)(:([0-9]+))?.*#\3#p' <<<"$uri")"
        [[ -z "$host" ]] && continue
        port="$(sed -nE 's#^[a-z]+://([^/:@]+@)?(\[[^]]+\]|[^/:]+):([0-9]+).*#\3#p' <<<"$uri")"
        [[ -z "$port" ]] && case "$uri" in ipp*) port=631 ;; http:*) port=80 ;; https:*) port=443 ;; socket:*) port=9100 ;; lpd:*) port=515 ;; esac
        host="${host//[\[\]]/}"
        # Queue URIs come from admins / the portal: accept only plain host names
        # or IPs and pass them as arguments — never interpolate into a shell string.
        if [[ ! "$host" =~ ^[A-Za-z0-9._:-]+$ || ! "$port" =~ ^[0-9]{1,5}$ ]]; then down+=("$q (unparsable URI)"); continue; fi
        if python3 -c 'import socket,sys; socket.create_connection((sys.argv[1], int(sys.argv[2])), timeout=4).close()' "$host" "$port" 2>/dev/null
        then up=$((up+1)); else down+=("$q ($host:$port)"); fi
    done < <(lpstat -v 2>/dev/null | grep -E ': (ipps?|https?|socket|lpd)://' | grep -vE '://(localhost|127\.0\.0\.1)[:/]')
    if [[ ${#down[@]} -gt 0 ]]; then record printer_network offline "network printer switched off or unreachable: ${down[*]}"
    elif [[ "$up" -gt 0 ]]; then record printer_network ok "$up network printer(s) reachable"
    else record printer_network skip "no network printer queues"; fi
}

check_cups_queues() {
    command -v lpstat >/dev/null || { record cups_queues skip "lpstat not installed"; return; }
    local q out=() disabled=()
    while read -r q; do [[ -n "$q" ]] && disabled+=("$q"); done < <(lpstat -p 2>/dev/null | awk '/disabled/ {print $2}')
    for q in "${disabled[@]}"; do
        if fix cupsenable "$q" && fix cupsaccept "$q"; then out+=("re-enabled $q"); else out+=("$q disabled"); fi
    done
    # stuck jobs: oldest job older than STUCK_MIN while a printer IS attached
    local oldest now age
    # lpstat -o prints the submit time in the locale's date format; the
    # regex accepts both the "Thu 02 Jan 2027 10:00:00 AM UTC" and the
    # "Thu Jan  2 10:00:00 2027" styles, which `date -d` can parse back.
    oldest="$(lpstat -o -W not-completed 2>/dev/null | head -1 | grep -oE '[A-Z][a-z]{2} [0-9]{1,2} [A-Z][a-z]{2} [0-9]{4} [0-9:]{8} [AP]M [A-Z]+|[A-Z][a-z]{2} [A-Z][a-z]{2} +[0-9]{1,2} [0-9:]{8} [0-9]{4}')"
    if [[ -n "$oldest" ]] && usb_printer_present; then
        now=$(date +%s); age=$(( (now - $(date -d "$oldest" +%s 2>/dev/null || echo "$now")) / 60 ))
        if [[ "$age" -ge "$STUCK_MIN" ]]; then
            if fix systemctl restart cups; then out+=("job stuck ${age} min → restarted cups"); else out+=("job stuck ${age} min"); fi
        fi
    fi
    if [[ ${#out[@]} -eq 0 ]]; then record cups_queues ok "queues enabled, no stuck jobs"
    elif printf '%s\n' "${out[@]}" | grep -qvE '^(re-enabled|job stuck .* restarted)'; then record cups_queues fail "${out[*]}"
    else record cups_queues fixed "${out[*]}"; fi
}

# ---------------------------------------------------------------- SANE
xml_ok() { python3 -c 'import sys,xml.etree.ElementTree as E; E.parse(sys.argv[1])' "$1" 2>/dev/null; }
check_sane_config() {
    local f bad=() fixed=()
    for f in /etc/sane.d/*.conf; do
        [[ -f "$f" ]] || continue
        grep -qE '^[[:space:]]*<' "$f" || continue      # only XML-format backend configs
        xml_ok "$f" && continue
        # repair: keep everything up to the last closing root tag, drop the trailing junk
        local tmp; tmp="$(mktemp)"
        python3 - "$f" "$tmp" <<'PY' 2>/dev/null
import re, sys
src = open(sys.argv[1], encoding="utf-8", errors="replace").read()
m = re.search(r"<\s*([A-Za-z_][\w.-]*)", re.sub(r"<\?.*?\?>|<!--.*?-->", "", src, flags=re.S))
end = src.rfind("</%s>" % m.group(1)) if m else -1
if end < 0: sys.exit(1)
open(sys.argv[2], "w", encoding="utf-8").write(src[:end + len(m.group(1)) + 3] + "\n")
PY
        if [[ -s "$tmp" ]] && xml_ok "$tmp" && [[ "$DRY" == 0 ]]; then
            cp -n "$f" "$f.pre-doctor" && cat "$tmp" > "$f" && fixed+=("$(basename "$f")")
        else bad+=("$(basename "$f")"); fi
        rm -f "$tmp"
    done
    if [[ ${#bad[@]} -gt 0 ]]; then record sane_config fail "unparsable XML config: ${bad[*]}"
    elif [[ ${#fixed[@]} -gt 0 ]]; then record sane_config fixed "trimmed junk after XML root in: ${fixed[*]} (backup *.pre-doctor)"
    else record sane_config ok "SANE XML configs parse"; fi
}

# ---------------------------------------------------------------- scanners
expected_scanners_from_queues() {  # catalogue: a USB print queue for a device that can also scan
    [[ -f "$QUIRKS_JSON" ]] || return 0
    local uris; uris="$(lpstat -v 2>/dev/null | grep -oE 'usb://[^ ]+' | sed 's/?.*//')"
    [[ -z "$uris" ]] && return 0
    jq -r --arg u "$uris" '($u | split("\n")) as $us | .devices | to_entries[]
        | select((.value.scan.sane_backend // "") != "" and (.value.print.uri_hint // "") != "")
        | select(.value.print.uri_hint as $h | $us | index($h)) | .key' "$QUIRKS_JSON" 2>/dev/null
}
check_scanner_presence() {
    local attached known expected
    attached="$(usb_scanner_ids)"
    known="$(cat "$KNOWN_SCANNERS" 2>/dev/null)"
    expected="$(printf '%s\n%s\n' "$known" "$(expected_scanners_from_queues)" | sed '/^$/d' | sort -u)"
    if [[ -n "$attached" ]]; then
        record scanner_usb ok "scanner attached: $(for i in $attached; do dev_name "$i"; done | paste -sd, -)"
    elif [[ -n "$expected" ]]; then
        record scanner_usb offline "scanner unavailable — $(for i in $expected; do dev_name "$i"; done | paste -sd, -) switched off or disconnected"
    else record scanner_usb ok "no USB scanner configured"; fi
}

check_scanner_detect() {
    local attached; attached="$(usb_scanner_ids)"
    [[ -z "$attached" ]] && { record scanner_detect skip "no USB scanner attached"; return; }
    if scan_running; then record scanner_detect skip "scan in progress"; return; fi
    sane_list
    if [[ -n "$(local_sane_devices)" ]]; then
        # remember which USB devices are real scanners, so "switched off" can be reported later
        [[ "$DRY" == 0 ]] && { cat "$KNOWN_SCANNERS" 2>/dev/null; echo "$attached"; } | sed '/^$/d' | sort -u > "$KNOWN_SCANNERS.tmp" && mv "$KNOWN_SCANNERS.tmp" "$KNOWN_SCANNERS"
        record scanner_detect ok "SANE lists: $(local_sane_devices | paste -sd, -)"; return
    fi
    if [[ -x "$REPO_DIR/scripts/apply-device-quirks.sh" && "$DRY" == 0 ]]; then
        "$REPO_DIR/scripts/apply-device-quirks.sh" >/dev/null 2>&1 || true
        sane_list
        [[ -n "$(local_sane_devices)" ]] && { record scanner_detect fixed "re-applied device quirks; SANE now lists $(local_sane_devices | paste -sd, -)"; return; }
    fi
    record scanner_detect fail "USB scanner attached ($(for i in $attached; do dev_name "$i"; done | paste -sd, -)) but no SANE backend lists it — driver missing or misconfigured"
}

# 21780 == USBDEVFS_RESET (_IO('U', 20)): same as `usbreset`, re-enumerates
# the device without physically unplugging it. Needs write access to the
# /dev/bus/usb node (root).
usb_reset_node() { python3 -c 'import fcntl,os,sys; fd=os.open(sys.argv[1], os.O_WRONLY); fcntl.ioctl(fd, 21780, 0); os.close(fd)' "$1"; }  # USBDEVFS_RESET
usb_node_for_id() { local l; l="$(lsusb -d "$1" 2>/dev/null | head -1)"; [[ -n "$l" ]] && printf '/dev/bus/usb/%s/%s\n' "$(awk '{print $2}' <<<"$l")" "$(awk '{print $4}' <<<"$l" | tr -d :)"; }
reset_target() {  # /dev/bus/usb node for a SANE device name, across backend naming styles
    local dev="$1" id bus num
    id="$(grep -oiE 'usb;[0-9a-f]{4};[0-9a-f]{4}' <<<"$dev" | cut -d';' -f2- | tr ';' ':')"          # smfp/xerox_mfp style
    [[ -n "$id" ]] && { usb_node_for_id "$id"; return; }
    if [[ "$dev" =~ libusb:([0-9]{3}):([0-9]{3}) ]]; then bus="${BASH_REMATCH[1]}"; num="${BASH_REMATCH[2]}"   # epson2/genesys/… style
        echo "/dev/bus/usb/$bus/$num"; return; fi
    local ids; ids="$(usb_scanner_ids)"                                                              # single attached scanner
    [[ "$(wc -l <<<"$ids")" == 1 && -n "$ids" ]] && usb_node_for_id "$ids"
}
check_scanner_busy() {
    if scan_running; then record scanner_busy skip "scan in progress"; return; fi
    local dev out; dev="$(local_sane_devices | head -1)"
    [[ -z "$dev" ]] && { record scanner_busy skip "no local scanner listed"; return; }
    out="$(timeout 60 scanimage -d "$dev" -A 2>&1 >/dev/null || true)"
    grep -qi "busy" <<<"$out" || { record scanner_busy ok "scanner responds"; return; }
    local now last node; now=$(date +%s); last=$(cat "$RESET_STAMP" 2>/dev/null || echo 0); node="$(reset_target "$dev")"
    if [[ -n "$node" ]] && (( now - last > USB_RESET_COOLDOWN_S )) && [[ "$DRY" == 0 ]]; then
        echo "$now" > "$RESET_STAMP"
        usb_reset_node "$node" && sleep 8
        out="$(timeout 60 scanimage -d "$dev" -A 2>&1 >/dev/null || true)"
        grep -qi "busy" <<<"$out" || { record scanner_busy fixed "scanner was stuck busy; USB reset cleared it"; return; }
    fi
    record scanner_busy fail "scanner stuck 'Device busy' with no scan running — switch the scanner/printer off for 10 s and on again"
}

# ---------------------------------------------------------------- scan → PDF
check_pdf_pipeline() {
    command -v convert >/dev/null || { record pdf_pipeline skip "ImageMagick not installed"; return; }
    local changed="" d; d="$(mktemp -d)"
    if id scanservjs >/dev/null 2>&1; then chown scanservjs "$d"; fi   # private dir owned by the test user (no 0777)
    if [[ -x "$REPO_DIR/scripts/fix-imagemagick-policy.sh" && "$DRY" == 0 ]]; then
        changed="$("$REPO_DIR/scripts/fix-imagemagick-policy.sh" 2>/dev/null)"
    fi
    local as=(); id scanservjs >/dev/null 2>&1 && as=(runuser -u scanservjs --)
    ( cd "$d" && "${as[@]}" convert -size 64x64 xc:white p1.png && echo p1.png | "${as[@]}" convert @- out.pdf ) >/dev/null 2>&1
    if [[ -s "$d/out.pdf" ]]; then
        [[ -n "$changed" ]] && record pdf_pipeline fixed "ImageMagick policy blocked PDF output; relaxed it" || record pdf_pipeline ok "convert @- → PDF works"
    else record pdf_pipeline fail "ImageMagick cannot build a PDF from a page list (scanservjs PDF scans will fail)"; fi
    rm -rf "$d"
}

# ---------------------------------------------------------------- portal download round-trip
check_portal_download() {
    unit_known printershare-portal || { record portal_download skip "portal not installed"; return; }
    [[ -d "$SCANS_PATH" ]] || { record portal_download warn "scans dir $SCANS_PATH missing"; return; }
    local name="printershare-doctor probe 00.00.00.pdf" url code   # no leading dot: express ignores dotfiles
    url="http://127.0.0.1:${PORTAL_PORT}/api/v1/scans/$(python3 -c 'import sys,urllib.parse;print(urllib.parse.quote(sys.argv[1]))' "$name")"
    printf '%%PDF-1.3\n%%doctor\n' > "$SCANS_PATH/$name"
    code="$(curl -s -m 10 -o /dev/null -w '%{http_code}' "$url")"
    if [[ "$code" != 200 ]] && fix systemctl restart printershare-portal; then
        sleep 5; code="$(curl -s -m 10 -o /dev/null -w '%{http_code}' "$url")"
        rm -f "$SCANS_PATH/$name"
        [[ "$code" == 200 ]] && { record portal_download fixed "scan download failed; portal restart fixed it"; return; }
    fi
    rm -f "$SCANS_PATH/$name"
    [[ "$code" == 200 ]] && record portal_download ok "portal serves scan files (names with spaces)" \
        || record portal_download fail "portal returned HTTP $code for a scanservjs-style filename"
}

check_disk() {
    local pct; pct="$(df -P "$SCANS_PATH" 2>/dev/null | awk 'NR==2 {gsub("%","",$5); print $5}')"
    [[ -z "$pct" ]] && { record disk skip "scans dir not found"; return; }
    if   (( pct >= 95 )); then record disk fail "scans filesystem ${pct}% full"
    elif (( pct >= 85 )); then record disk warn "scans filesystem ${pct}% full"
    else record disk ok "scans filesystem ${pct}% used"; fi
}

# ---------------------------------------------------------------- run
check_services
check_printer_usb
check_printer_network
check_scanner_presence
check_cups_queues
check_sane_config
check_scanner_detect
check_scanner_busy
check_pdf_pipeline
check_portal_download
check_disk

# Build doctor.json. Shape (consumed by portal/server/lib/doctor-status.js
# and /api/v1/health):
#   overall        ok | warn | fail   (worst check; "fixed" still counts ok)
#   printer/scanner {status: online|offline|error|not_configured|unknown,
#                    message} — a friendly summary for the dashboard
#   fixes_applied  ids of checks that repaired something this run
#   checks         [{id, status, message}] raw results in run order
PREV="$(cat "$STATUS_FILE" 2>/dev/null || echo '{}')"
JSON="$(printf '%s\n' "${RESULTS[@]}" | python3 -c '
import sys, json, time
checks = []
for line in sys.stdin:
    line = line.rstrip("\n")
    if not line: continue
    cid, st, msg = (line.split("\t") + ["", ""])[:3]
    checks.append({"id": cid, "status": st, "message": msg})
rank = {"ok": 0, "skip": 0, "fixed": 1, "offline": 2, "warn": 2, "fail": 3}
worst = max((rank.get(c["status"], 0) for c in checks), default=0)
overall = {0: "ok", 1: "ok", 2: "warn", 3: "fail"}[worst]
devices = {c["id"]: c for c in checks}
def dev(cid):
    c = devices.get(cid)
    if not c or c["status"] in ("skip",): return {"status": "unknown", "message": ""}
    st = {"ok": "online", "fixed": "online", "offline": "offline", "fail": "offline" if "switched off" in c["message"] else "error", "warn": "error"}[c["status"]]
    if c["status"] == "ok" and c["message"].startswith("no "): st = "not_configured"
    return {"status": st, "message": c["message"]}
pu, pn = dev("printer_usb"), dev("printer_network")
printer = pn if pn["status"] == "offline" and pu["status"] in ("not_configured", "online", "unknown") else pu
if printer["status"] == "not_configured" and pn["status"] == "online": printer = pn
print(json.dumps({"overall": overall, "printer": printer, "scanner": dev("scanner_usb"), "dry_run": '"$DRY"' == 1, "checked_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
                  "fixes_applied": [c["id"] for c in checks if c["status"] == "fixed"], "checks": checks}, indent=1))
')"
[[ "$DRY" == 0 ]] && { printf '%s\n' "$JSON" > "$STATUS_FILE.tmp" && mv "$STATUS_FILE.tmp" "$STATUS_FILE"; }

# webhook on change (overall state, any non-ok check set, or a fix applied)
if [[ -n "${PRINTERSHARE_ALERT_WEBHOOK:-}" && "$DRY" == 0 ]]; then
    sig() { python3 -c 'import sys,json; d=json.loads(sys.stdin.read() or "{}"); print(d.get("overall"), sorted((c["id"],c["status"]) for c in d.get("checks",[]) if c["status"] in ("warn","fail")))'; }
    if [[ "$(sig <<<"$JSON")" != "$(sig <<<"$PREV")" ]] || grep -q '"status": "fixed"' <<<"$JSON"; then
        curl -s -m 10 -H 'Content-Type: application/json' -d "$JSON" "$PRINTERSHARE_ALERT_WEBHOOK" >/dev/null || true
    fi
fi
[[ "$JSON_OUT" == 1 ]] && printf '%s\n' "$JSON"
exit 0
