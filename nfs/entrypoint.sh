#!/bin/bash
# Beta test version v1.3.0
# ─────────────────────────────────────────────────────────────────────────────
# ps-nfs-entrypoint — generate /etc/exports from the environment and run the
# kernel NFS server in the foreground.
#
# Purpose:  Export the scans directory to the client networks chosen in the
#           portal Security wizard (see nfs/Dockerfile for the env vars).
# Usage:    container ENTRYPOINT (no arguments).
# Exit codes:
#   0  stopped cleanly (SIGTERM)
#   1  invalid configuration (no/invalid ALLOWED_NETWORKS, bad path)
#   2  the nfsd kernel filesystem could not be mounted (module missing on
#      the host or container not privileged)
# Side effects: mounts nfsd + rpc_pipefs inside the container, starts
#   rpcbind, rpc.statd, rpc.nfsd (kernel threads on the HOST kernel) and
#   rpc.mountd; on SIGTERM unexports everything and stops nfsd threads.
#
# Export options mirror portal/server/lib/security-config.js
# renderExportsBlock(): sync, no_subtree_check, root_squash, insecure;
# read-only unless NFS_READONLY=false.
# ─────────────────────────────────────────────────────────────────────────────
set -euo pipefail

EXPORT_PATH="${NFS_EXPORT_PATH:-/exports/scans}"
NFS_READONLY="${NFS_READONLY:-true}"
ALLOWED_NETWORKS="${ALLOWED_NETWORKS:-}"
MOUNTD_PORT=20048

die() { echo "[nfs] ERROR: $*" >&2; exit "${2:-1}"; }

[[ "$EXPORT_PATH" =~ ^/[A-Za-z0-9_./-]+$ ]] || die "invalid NFS_EXPORT_PATH"
case "$NFS_READONLY" in true) mode=ro ;; false) mode=rw ;; *) die "NFS_READONLY must be true or false" ;; esac

clients=""
IFS=',' read -r -a nets <<< "$ALLOWED_NETWORKS"
for n in "${nets[@]}"; do
    n="${n//[[:space:]]/}"
    [[ -z "$n" ]] && continue
    [[ "$n" =~ ^[0-9A-Fa-f:.]+/[0-9]{1,3}$ ]] || die "invalid network in ALLOWED_NETWORKS: $n"
    # fsid=0 makes the export itself the NFSv4 root: the container's "/" is
    # overlayfs, which cannot be exported, so a pseudo-root built through it
    # fails (ENOENT). v4 clients mount <server>:/, v3 clients <server>:/exports/scans.
    clients+=" ${n}(${mode},sync,no_subtree_check,root_squash,insecure,fsid=0)"
done
[[ -n "$clients" ]] || die "ALLOWED_NETWORKS is empty — refusing to export to everyone (run the portal Security wizard)"

mkdir -p "$EXPORT_PATH"
echo "${EXPORT_PATH}${clients}" > /etc/exports
echo "[nfs] /etc/exports: $(cat /etc/exports)"

# ── Kernel interfaces ───────────────────────────────────────────────────────
mountpoint -q /proc/fs/nfsd || mount -t nfsd nfsd /proc/fs/nfsd \
    || die "cannot mount nfsd (load the nfs/nfsd modules on the host and run privileged)" 2
mountpoint -q /var/lib/nfs/rpc_pipefs || mount -t rpc_pipefs rpc_pipefs /var/lib/nfs/rpc_pipefs || true

shutdown() {
    echo "[nfs] stopping"
    exportfs -ua || true
    rpc.nfsd 0 || true
    kill "${MOUNTD_PID:-0}" 2>/dev/null || true
    exit 0
}
trap shutdown TERM INT

# ── Daemons ─────────────────────────────────────────────────────────────────
rpcbind -w
rpc.statd --no-notify || true
exportfs -ra
rpc.nfsd --port 2049 8
rpc.mountd --port "$MOUNTD_PORT" --foreground &
MOUNTD_PID=$!
echo "[nfs] serving ${EXPORT_PATH} (${mode}) to:${clients}"
wait "$MOUNTD_PID"
