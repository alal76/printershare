#!/bin/bash
# Beta test version v1.3.0
# Connect a Linux client to the printershare server.
# Usage: bash client-linux.sh <SERVER_IP> [usbip|smb|nfs|printer|all]
#
# Purpose: one-shot helper for Debian/Ubuntu clients. Without an action it
# shows an interactive menu. Actions:
#   usbip    install usbip tools, list the server's exports, attach a busid
#   smb      mount //<server>/Scans at /mnt/printershare-scans (CIFS)
#   nfs      mount <server>:/exports/scans at /mnt/printershare-scans-nfs
#   printer  create a local IPP Everywhere queue "<name>_remote" pointing at
#            ipp://<server>:631/printers/<name> and make it the default
#   all      all of the above in sequence
# (For a per-printer installer with the right driver, the portal's
#  http://<server>/setup page is usually the easier route.)
#
# Environment variables:
#   SMB_USER   Samba user     (default: scanner)
#   SMB_PASS   Samba password (default: scanner123 — the legacy demo value;
#              set it to the password configured on your server)
#
# Exit codes:
#   0 — action finished (or "q" in the menu)
#   1 — SERVER_IP missing, or the action needs root and was run without it
#   other non-zero — a failing apt/mount/usbip/lpadmin step (set -e)
#
# Side effects (every action needs root; apt-based distros only):
#   - apt installs linux-tools / cifs-utils / nfs-common / cups as needed
#   - creates mount points under /mnt and mounts shares
#   - optionally appends an /etc/fstab line. NOTE: the SMB fstab entry
#     stores SMB_PASS in plain text in the world-readable /etc/fstab; use a
#     root-only credentials= file instead if that matters to you.
#   - adds a CUPS queue and changes the default printer (printer action)
#
# Security: USB/IP and NFS are unauthenticated/unencrypted — trusted LAN
# or VPN only.
set -euo pipefail

SERVER_IP="${1:-}"
ACTION="${2:-menu}"
[[ -z "$SERVER_IP" ]] && { echo "Usage: $0 <SERVER_IP> [usbip|smb|nfs|printer|all]"; exit 1; }

SMB_USER="${SMB_USER:-scanner}"
SMB_PASS="${SMB_PASS:-scanner123}"
SMB_MOUNT="/mnt/printershare-scans"
NFS_MOUNT="/mnt/printershare-scans-nfs"

require_root() { [[ $EUID -eq 0 ]] || { echo "Re-run as root for this action."; exit 1; }; }

do_usbip() {
    require_root
    apt-get install -y --no-install-recommends linux-tools-generic "linux-tools-$(uname -r)"
    modprobe vhci-hcd || true
    echo "==> Devices on ${SERVER_IP}:"
    usbip list -r "$SERVER_IP" || true
    read -rp "Enter busid to attach (e.g. 1-2): " BUSID
    usbip attach -r "$SERVER_IP" -b "$BUSID"
    echo "==> Attached. Run 'lsusb' to verify."
}

do_smb() {
    require_root
    apt-get install -y --no-install-recommends cifs-utils
    mkdir -p "$SMB_MOUNT"
    mount -t cifs "//${SERVER_IP}/Scans" "$SMB_MOUNT" \
        -o "username=${SMB_USER},password=${SMB_PASS},iocharset=utf8"
    echo "==> Samba share mounted at ${SMB_MOUNT}"
    read -rp "Add to /etc/fstab? [y/N]: " F
    [[ "$F" =~ ^[Yy]$ ]] && \
        echo "//${SERVER_IP}/Scans ${SMB_MOUNT} cifs username=${SMB_USER},password=${SMB_PASS},iocharset=utf8,_netdev 0 0" >> /etc/fstab && \
        echo "==> Added to /etc/fstab"
}

do_nfs() {
    require_root
    apt-get install -y --no-install-recommends nfs-common
    mkdir -p "$NFS_MOUNT"
    # vers=3: the Docker NFS export is the v4 root (<server>:/), so the
    # /exports/scans path is a v3 path.
    mount -t nfs "${SERVER_IP}:/exports/scans" "$NFS_MOUNT" -o "vers=3,rw,soft,intr"
    echo "==> NFS mounted at ${NFS_MOUNT}"
    read -rp "Add to /etc/fstab? [y/N]: " F
    [[ "$F" =~ ^[Yy]$ ]] && \
        echo "${SERVER_IP}:/exports/scans ${NFS_MOUNT} nfs vers=3,rw,soft,intr,_netdev 0 0" >> /etc/fstab && \
        echo "==> Added to /etc/fstab"
}

do_printer() {
    require_root
    apt-get install -y --no-install-recommends cups cups-client
    echo "==> Printers on ${SERVER_IP}:"
    lpstat -h "$SERVER_IP" -a 2>/dev/null || true
    echo "    (Tip: http://${SERVER_IP}/setup offers a ready-made installer per printer.)"
    read -rp "Enter printer queue name: " PNAME
    # No -h: create the queue locally, pointing at the server's queue.
    lpadmin -p "${PNAME}_remote" -E \
            -v "ipp://${SERVER_IP}:631/printers/${PNAME}" -m everywhere
    lpoptions -d "${PNAME}_remote"
    echo "==> Printer '${PNAME}_remote' added and set as default."
}

# Interactive menu; an unknown choice simply redraws it (recursively).
show_menu() {
    echo ""
    echo "printershare Client — server: ${SERVER_IP}"
    echo "  1) Attach USB/IP device"
    echo "  2) Mount Samba share"
    echo "  3) Mount NFS share"
    echo "  4) Add CUPS printer"
    echo "  5) All of the above"
    echo "  q) Quit"
    read -rp "Choice: " C
    case "$C" in
        1) do_usbip ;; 2) do_smb ;; 3) do_nfs ;; 4) do_printer ;;
        5) do_usbip; do_smb; do_nfs; do_printer ;;
        q) exit 0 ;; *) show_menu ;;
    esac
}

case "$ACTION" in
    usbip)   do_usbip ;;
    smb)     do_smb ;;
    nfs)     do_nfs ;;
    printer) do_printer ;;
    all)     do_usbip; do_smb; do_nfs; do_printer ;;
    *)       show_menu ;;
esac
