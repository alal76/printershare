#!/bin/bash
# Beta test version v1.3.0
# Connect a Linux client to the printershare server.
# Usage: bash client-linux.sh <SERVER_IP> [usbip|smb|nfs|printer|all]
#
# Purpose: one-shot helper for Debian/Ubuntu clients. Without an action it
# shows an interactive menu. Actions:
#   usbip    install usbip tools, list the server's exports, attach a busid
#   smb      mount //<server>/Scans at /mnt/printershare-scans (CIFS)
#   nfs      mount the scans export at /mnt/printershare-scans-nfs (NFSv4).
#            Tries NFS_PATH if set, else the native-install path
#            <server>:/srv/printershare/scans, else the Docker export root
#            <server>:/ . NFS must be enabled in the portal's Security step.
#   printer  create a local IPP Everywhere queue "<name>_remote" pointing at
#            ipp://<server>:631/printers/<name> and make it the default
#   all      all of the above in sequence
# (For a per-printer installer with the right driver, the portal's
#  http://<server>/setup page is usually the easier route.)
#
# Environment variables:
#   SMB_USER   Samba user     (default: scanner)
#   SMB_PASS   Samba password. There is no default: if unset you are
#              prompted (input hidden). It is never echoed or put on a
#              command line.
#   NFS_PATH   export path override (e.g. /srv/printershare/scans on a native
#              install with a custom SCANS_PATH)
#
# Exit codes:
#   0 — action finished (or "q" in the menu)
#   1 — SERVER_IP missing, or the action needs root and was run without it
#   other non-zero — a failing apt/mount/usbip/lpadmin step (set -e)
#
# Side effects (every action needs root; apt-based distros only):
#   - apt installs linux-tools / cifs-utils / nfs-common / cups as needed
#   - creates mount points under /mnt and mounts shares
#   - the SMB credentials go into a root-only (0600) file,
#     /etc/printershare-smb.cred, referenced with credentials= by the mount
#     and the optional /etc/fstab line (no password in fstab or argv)
#   - adds a CUPS queue and changes the default printer (printer action)
#
# Security: USB/IP and NFS are unauthenticated/unencrypted — trusted LAN
# or VPN only.
set -euo pipefail

SERVER_IP="${1:-}"
ACTION="${2:-menu}"
[[ -z "$SERVER_IP" ]] && { echo "Usage: $0 <SERVER_IP> [usbip|smb|nfs|printer|all]"; exit 1; }

SMB_USER="${SMB_USER:-scanner}"
SMB_PASS="${SMB_PASS:-}"
SMB_CRED="/etc/printershare-smb.cred"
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
    if [[ -z "$SMB_PASS" ]]; then
        read -rsp "Samba password for ${SMB_USER}: " SMB_PASS; echo
        [[ -n "$SMB_PASS" ]] || { echo "No password given."; exit 1; }
    fi
    # Root-only credentials file: keeps the password out of argv and fstab.
    ( umask 077; printf 'username=%s\npassword=%s\n' "$SMB_USER" "$SMB_PASS" > "$SMB_CRED" )
    mount -t cifs "//${SERVER_IP}/Scans" "$SMB_MOUNT" -o "credentials=${SMB_CRED},iocharset=utf8"
    echo "==> Samba share mounted at ${SMB_MOUNT}"
    read -rp "Add to /etc/fstab? [y/N]: " F
    if [[ "$F" =~ ^[Yy]$ ]]; then
        grep -qs " ${SMB_MOUNT} cifs " /etc/fstab || \
            echo "//${SERVER_IP}/Scans ${SMB_MOUNT} cifs credentials=${SMB_CRED},iocharset=utf8,_netdev 0 0" >> /etc/fstab
        echo "==> Added to /etc/fstab"
    fi
}

do_nfs() {
    require_root
    apt-get install -y --no-install-recommends nfs-common
    mkdir -p "$NFS_MOUNT"
    # Native installs export the real scans path; the Docker image's export
    # is the NFSv4 root, so there the path is "/".
    local path="" p
    for p in ${NFS_PATH:+"$NFS_PATH"} /srv/printershare/scans /; do
        if mount -t nfs -o "vers=4,soft" "${SERVER_IP}:${p}" "$NFS_MOUNT" 2>/dev/null; then
            path="$p"; break
        fi
    done
    [[ -n "$path" ]] || { echo "NFS mount failed. Is NFS enabled in the portal's Security step and this client in the allowed networks?"; exit 1; }
    echo "==> NFS ${SERVER_IP}:${path} mounted at ${NFS_MOUNT} (read-only unless enabled read-write on the server)"
    read -rp "Add to /etc/fstab? [y/N]: " F
    if [[ "$F" =~ ^[Yy]$ ]]; then
        grep -qs " ${NFS_MOUNT} nfs " /etc/fstab || \
            echo "${SERVER_IP}:${path} ${NFS_MOUNT} nfs vers=4,soft,_netdev 0 0" >> /etc/fstab
        echo "==> Added to /etc/fstab"
    fi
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
