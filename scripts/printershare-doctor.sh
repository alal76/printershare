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
#   printer_usb     jobs queued but no USB printer attached (cable pulled,
#                   printer off)                                → report only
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
exec 9>"$LOCK_FILE"
flock -n 9 || exit 0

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
usb_ids()          { lsusb 2>/dev/null | grep -oE 'ID [0-9a-fA-F]{4}:[0-9a-fA-F]{4}' | cut -c4- | tr 'A-F' 'a-f' | sort -u; }
usb_printer_present() {
    # any attached device with a USB printer-class (07) interface, or any device in the quirks catalogue
    lsusb -v 2>/dev/null | grep -qE 'bInterfaceClass +7 ' && return 0
    [[ -f "$QUIRKS_JSON" ]] || return 1
    local id; for id in $(usb_ids); do jq -e --arg id "$id" '.devices[$id]' "$QUIRKS_JSON" >/dev/null 2>&1 && return 0; done
    return 1
}
catalogue_scanners() {  # "vid:pid name" for attached devices the catalogue says can scan
    [[ -f "$QUIRKS_JSON" ]] || return 0
    local id; for id in $(usb_ids); do
        jq -r --arg id "$id" '.devices[$id] | select(. != null and .scan != null and (.scan.sane_backend // "") != "") | "\($id) \(.name)"' "$QUIRKS_JSON" 2>/dev/null
    done
}

# ---------------------------------------------------------------- printer / CUPS
KNOWN_SCANNERS="$STATE_DIR/doctor-known-scanners.txt"   # catalogued scanners seen attached before
usb_queues() { lpstat -v 2>/dev/null | sed -n 's/^device for \([^:]*\): usb:.*/\1/p'; }
check_printer_usb() {
    local queued queues; queued="$(lpstat -o 2>/dev/null | wc -l)"; queues="$(usb_queues | paste -sd, -)"
    if usb_printer_present; then record printer_usb ok "USB printer attached${queues:+ (queue: $queues)}"
    elif [[ "$queued" -gt 0 ]]; then
        record printer_usb fail "printer switched off or disconnected — $queued job(s) waiting; switch it on / check the USB cable"
    elif [[ -n "$queues" ]]; then
        record printer_usb offline "printer switched off or disconnected (queue $queues) — jobs will wait until it is back"
    else record printer_usb ok "no USB printer configured"; fi
}

expected_scanners_from_queues() {  # catalogue ids whose print.uri_hint matches a CUPS usb queue and that can scan
    [[ -f "$QUIRKS_JSON" ]] || return 0
    local uris; uris="$(lpstat -v 2>/dev/null | grep -oE 'usb://[^ ]+' | sed 's/?.*//')"
    [[ -z "$uris" ]] && return 0
    jq -r --arg u "$uris" '($u | split("\n")) as $us | .devices | to_entries[]
        | select((.value.scan.sane_backend // "") != "" and (.value.print.uri_hint // "") != "")
        | select(.value.print.uri_hint as $h | $us | index($h)) | .key' "$QUIRKS_JSON" 2>/dev/null
}
check_scanner_presence() {
    local attached; attached="$(catalogue_scanners)"
    if [[ -n "$attached" ]]; then
        [[ "$DRY" == 0 ]] && { cat "$KNOWN_SCANNERS" 2>/dev/null; cut -d' ' -f1 <<<"$attached"; } | sort -u > "$KNOWN_SCANNERS.tmp" && mv "$KNOWN_SCANNERS.tmp" "$KNOWN_SCANNERS"
        record scanner_usb ok "scanner attached: $(cut -d' ' -f2- <<<"$attached" | paste -sd, -)"
    elif [[ -s "$KNOWN_SCANNERS" ]] || [[ -n "$(expected_scanners_from_queues)" ]]; then
        { cat "$KNOWN_SCANNERS" 2>/dev/null; expected_scanners_from_queues; } | sort -u > "$STATE_DIR/.ks" && [[ "$DRY" == 0 ]] && mv "$STATE_DIR/.ks" "$KNOWN_SCANNERS"
        [[ -f "$STATE_DIR/.ks" ]] && { KNOWN_SCANNERS="$STATE_DIR/.ks"; }
        local names; names="$(while read -r id; do jq -r --arg id "$id" '.devices[$id].name // $id' "$QUIRKS_JSON" 2>/dev/null; done < "$KNOWN_SCANNERS" | paste -sd, -)"
        record scanner_usb offline "scanner unavailable — ${names:-scanner} switched off or disconnected"
    else record scanner_usb ok "no USB scanner configured"; fi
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

SANE_LIST=""
sane_list() { SANE_LIST="$(timeout 90 scanimage -L 2>/dev/null || true)"; }
check_scanner_detect() {
    local want; want="$(catalogue_scanners)"
    [[ -z "$want" ]] && { record scanner_detect skip "no scanner attached"; return; }
    if scan_running; then record scanner_detect skip "scan in progress"; return; fi
    local id vid pid missing=()
    sane_list
    while read -r id _; do
        vid="${id%%:*}"; pid="${id##*:}"
        grep -qiE "$vid.?$pid|0x$vid.*0x$pid" <<<"$SANE_LIST" || grep -qi "$(jq -r --arg id "$id" '.devices[$id].name' "$QUIRKS_JSON" | cut -d' ' -f2)" <<<"$SANE_LIST" || missing+=("$id")
    done <<<"$want"
    [[ ${#missing[@]} -eq 0 ]] && { record scanner_detect ok "SANE sees the attached scanner"; return; }
    if [[ -x "$REPO_DIR/scripts/apply-device-quirks.sh" ]] && [[ "$DRY" == 0 ]]; then
        "$REPO_DIR/scripts/apply-device-quirks.sh" >/dev/null 2>&1 || true
        sane_list
        local still=(); for id in "${missing[@]}"; do grep -qiE "${id%%:*}.?${id##*:}" <<<"$SANE_LIST" || still+=("$id"); done
        [[ ${#still[@]} -eq 0 ]] && { record scanner_detect fixed "re-applied device quirks; SANE now sees ${missing[*]}"; return; }
    fi
    record scanner_detect fail "USB scanner ${missing[*]} attached but SANE does not list it"
}

usb_reset() {  # usb_reset vid:pid → USBDEVFS_RESET on its /dev/bus/usb node
    local line bus dev
    line="$(lsusb -d "$1" 2>/dev/null | head -1)"; [[ -z "$line" ]] && return 1
    bus="$(awk '{print $2}' <<<"$line")"; dev="$(awk '{print $4}' <<<"$line" | tr -d :)"
    python3 -c 'import fcntl,os,sys; fd=os.open(sys.argv[1], os.O_WRONLY); fcntl.ioctl(fd, 21780, 0); os.close(fd)' "/dev/bus/usb/$bus/$dev"
}
check_scanner_busy() {
    [[ -z "$SANE_LIST" ]] && { record scanner_busy skip "no scanner listed"; return; }
    if scan_running; then record scanner_busy skip "scan in progress"; return; fi
    local dev out; dev="$(grep -oE "device \`[^']+'" <<<"$SANE_LIST" | grep -v airscan | head -1 | sed -E "s/device \`//; s/'$//")"
    [[ -z "$dev" ]] && { record scanner_busy skip "no local SANE device"; return; }
    out="$(timeout 60 scanimage -d "$dev" -A 2>&1 >/dev/null || true)"
    grep -qi "busy" <<<"$out" || { record scanner_busy ok "scanner responds"; return; }
    local now last id; now=$(date +%s); last=$(cat "$RESET_STAMP" 2>/dev/null || echo 0)
    id="$(grep -oE 'usb;[0-9a-fA-F]{4};[0-9a-fA-F]{4}' <<<"$dev" | cut -d';' -f2- | tr ';' ':')"
    if [[ -n "$id" ]] && (( now - last > USB_RESET_COOLDOWN_S )) && [[ "$DRY" == 0 ]]; then
        echo "$now" > "$RESET_STAMP"
        usb_reset "$id" && sleep 8
        out="$(timeout 60 scanimage -d "$dev" -A 2>&1 >/dev/null || true)"
        grep -qi "busy" <<<"$out" || { record scanner_busy fixed "scanner was stuck busy; USB reset cleared it"; return; }
    fi
    record scanner_busy fail "scanner stuck 'Device busy' with no scan running — switch the printer off for 10 s and on again"
}

# ---------------------------------------------------------------- scan → PDF
check_pdf_pipeline() {
    command -v convert >/dev/null || { record pdf_pipeline skip "ImageMagick not installed"; return; }
    local changed="" d; d="$(mktemp -d)"; chmod 777 "$d"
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
check_scanner_presence
check_cups_queues
check_sane_config
check_scanner_detect
check_scanner_busy
check_pdf_pipeline
check_portal_download
check_disk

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
    if c["status"] == "ok" and c["message"].startswith("no USB"): st = "not_configured"
    return {"status": st, "message": c["message"]}
print(json.dumps({"overall": overall, "printer": dev("printer_usb"), "scanner": dev("scanner_usb"), "dry_run": '"$DRY"' == 1, "checked_at": time.strftime("%Y-%m-%dT%H:%M:%S%z"),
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
