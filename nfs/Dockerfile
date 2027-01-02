# Beta test version v1.3.0
# ─────────────────────────────────────────────────────────────────────────────
# PrinterShare NFS image — exports the scans directory with the kernel NFS
# server (NFSv3 + NFSv4).
#
# Why an in-repo image: the previous third-party images are unmaintained
# (erichough/nfs-server: last release 2020; its fork obeoneorg/nfs-server:
# 2024-10). This image is a pinned Alpine release + nfs-utils, bumped by
# Dependabot and rebuilt for amd64 + arm64 by the release workflow.
#
# Exports are generated from the environment on every start; the portal's
# Security wizard writes these variables (NFS is off unless enabled there):
#   ALLOWED_NETWORKS  comma-separated client CIDRs (REQUIRED — nothing is
#                     exported to "*")
#   NFS_READONLY      true (default) = ro export; false = rw
#   NFS_EXPORT_PATH   exported directory inside the container (default /exports/scans)
#
# Runtime requirements (see docker-compose.yml):
#   - privileged (mounts the nfsd filesystem and starts kernel nfsd threads)
#   - the nfs/nfsd kernel modules loaded on the Docker host
# Ports: 2049/tcp (nfs), 111/tcp+udp (rpcbind), 20048/tcp+udp (mountd, pinned).
# ─────────────────────────────────────────────────────────────────────────────
FROM alpine:3.25.1

RUN apk add --no-cache nfs-utils bash tini \
 && mkdir -p /exports/scans /var/lib/nfs/rpc_pipefs /var/lib/nfs/v4recovery

COPY entrypoint.sh /usr/local/bin/ps-nfs-entrypoint
RUN chmod 0755 /usr/local/bin/ps-nfs-entrypoint

EXPOSE 2049 111/tcp 111/udp 20048/tcp 20048/udp

# Healthy = nfsd is registered with rpcbind and the export is active.
# 100003 = NFS program number (Alpine's rpcinfo prints no service names).
HEALTHCHECK --interval=30s --timeout=10s --start-period=20s --start-interval=2s --retries=3 \
    CMD rpcinfo -p 127.0.0.1 | grep -qw 100003 && exportfs -v | grep -q /exports || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/ps-nfs-entrypoint"]
