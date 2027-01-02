#!/bin/bash
# Beta test version v1.3.0
# Connect a macOS client to the printershare server.
# Usage: bash client-macos.sh <SERVER_IP> [smb|nfs|printer|usbip|all]
#
# Purpose: helper for macOS clients; without an action it shows a menu.
#   smb      open smb://<user>@<server>/Scans in Finder (Finder asks for the
#            password and can keep it in the Keychain); prints a mount_smbfs line
#   nfs      mount the scans export at /Volumes/Scans-NFS over NFSv3 (sudo;
#            resvport because Linux NFS servers require a privileged port).
#            Tries NFS_PATH, then the native path /srv/printershare/scans,
#            then the Docker path /exports/scans.
#   printer  point at the portal's /setup installers / AirPrint, or create
#            a local IPP Everywhere queue "<name>_lan" via lpadmin (sudo)
#   usbip    print USB/IP instructions only (no maintained native client
#            on macOS; installs Homebrew usbutils if brew is present)
#   all      all of the above
#
# Environment variables:
#   SMB_USER   Samba user     (default: scanner). No password is read or
#              stored by this script: Finder / mount_smbfs prompt for it.
#   NFS_PATH   export path override
#
# Exit codes:
#   0 — action finished (or "q" in the menu)
#   1 — SERVER_IP missing
#   other non-zero — a failing sudo/mount/lpadmin step (set -e)
#
# Side effects: prompts for sudo for the NFS mount and lpadmin; adds a CUPS
# queue and makes it the default printer. Run as a normal user (not root).
#
# Security: passwords never appear in URLs, argv or output.
set -euo pipefail

SERVER_IP="${1:-}"
ACTION="${2:-menu}"
[[ -z "$SERVER_IP" ]] && { echo "Usage: $0 <SERVER_IP> [smb|nfs|printer|usbip|all]"; exit 1; }

SMB_USER="${SMB_USER:-scanner}"

do_smb() {
    echo "==> Opening Samba share in Finder..."
    # No password in the URL: Finder prompts and can store it in the Keychain.
    open "smb://${SMB_USER}@${SERVER_IP}/Scans"
    echo "==> Opened smb://${SERVER_IP}/Scans"
    echo ""
    echo "  CLI mount (mount_smbfs prompts for the password):"
    echo "  mkdir -p ~/Scans && mount_smbfs '//${SMB_USER}@${SERVER_IP}/Scans' ~/Scans"
}

do_nfs() {
    echo "==> Mounting NFS share..."
    sudo mkdir -p /Volumes/Scans-NFS
    # NFSv3: native installs export the real scans path, the Docker image
    # serves /exports/scans to v3 clients (v4 root is "/").
    local path="" p
    for p in ${NFS_PATH:+"$NFS_PATH"} /srv/printershare/scans /exports/scans; do
        if sudo mount -t nfs -o vers=3,resvport,soft "${SERVER_IP}:${p}" /Volumes/Scans-NFS 2>/dev/null; then
            path="$p"; break
        fi
    done
    [[ -n "$path" ]] || { echo "NFS mount failed. Is NFS enabled in the portal's Security step?"; exit 1; }
    echo "==> Mounted ${SERVER_IP}:${path} at /Volumes/Scans-NFS"
}

do_printer() {
    echo "==> Easiest: open http://${SERVER_IP}/setup (Drivers & setup) and download the"
    echo "    macOS installer for your printer. Usually AirPrint finds it with no setup at all."
    echo ""
    echo "    Or add it via System Settings -> Printers & Scanners -> + -> IP"
    echo "    Protocol: IPP   Address: ${SERVER_IP}   Queue: /printers/<name>"
    echo ""
    echo "  Or via CLI:"
    lpstat -h "${SERVER_IP}:631" -a 2>/dev/null || true
    read -rp "  Enter CUPS queue name: " PNAME
    # No -h: the queue is created on this Mac, pointing at the server's queue.
    sudo lpadmin -p "${PNAME}_lan" -E \
            -v "ipp://${SERVER_IP}:631/printers/${PNAME}" -m everywhere
    lpoptions -d "${PNAME}_lan"
    echo "==> Printer '${PNAME}_lan' added."
}

do_usbip() {
    echo "==> USB/IP on macOS is experimental."
    echo "    Recommended: use usbipkit (https://usbipkit.com) or usbip-win macOS build."
    command -v brew &>/dev/null && brew install usbutils 2>/dev/null || true
    echo "    List devices:  usbip list -r ${SERVER_IP}"
    echo "    Attach:        sudo usbip attach -r ${SERVER_IP} -b <busid>"
}

show_menu() {
    echo ""
    echo "printershare Client (macOS) — server: ${SERVER_IP}"
    echo "  1) Mount Samba share (open in Finder)"
    echo "  2) Mount NFS share"
    echo "  3) Add network printer"
    echo "  4) USB/IP instructions"
    echo "  5) All of the above"
    echo "  q) Quit"
    read -rp "Choice: " C
    case "$C" in
        1) do_smb ;; 2) do_nfs ;; 3) do_printer ;; 4) do_usbip ;;
        5) do_smb; do_nfs; do_printer; do_usbip ;;
        q) exit 0 ;; *) show_menu ;;
    esac
}

case "$ACTION" in
    smb)     do_smb ;;
    nfs)     do_nfs ;;
    printer) do_printer ;;
    usbip)   do_usbip ;;
    all)     do_smb; do_nfs; do_printer; do_usbip ;;
    *)       show_menu ;;
esac
