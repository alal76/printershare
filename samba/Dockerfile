# Beta test version v1.3.0
# ─────────────────────────────────────────────────────────────────────────────
# PrinterShare Samba image — one SMB share for the scans directory.
#
# Why an in-repo image: the share's security settings (guest access,
# allowed client networks) are chosen in the portal's Security wizard and
# passed in as environment variables; the entrypoint renders smb.conf from
# them on every start. Third-party images either lack env-level control of
# guest access / `hosts allow` (dockurr/samba) or are unmaintained
# (dperson/samba). The base is a pinned Alpine release; Dependabot bumps it
# and the release workflow rebuilds this image for amd64 + arm64.
#
# Environment (all optional, safe defaults):
#   SAMBA_USER        share user                          (default: scanner)
#   SAMBA_PASS        share password — REQUIRED unless SAMBA_GUEST=true
#   SAMBA_SHARE       share name                          (default: Scans)
#   SAMBA_GUEST       true = guest (no password) access   (default: false)
#   ALLOWED_NETWORKS  comma-separated CIDRs allowed to connect, in addition
#                     to loopback (default: empty = loopback only)
#   SAMBA_UID/GID     owner of files written to the share (default: 1000)
#
# Ports: 445/tcp (SMB2/3). NetBIOS (139) is not used.
# Volume: /shared — the scans directory.
# ─────────────────────────────────────────────────────────────────────────────
FROM alpine:3.25.1

RUN apk add --no-cache samba samba-client tini bash \
 && rm -f /etc/samba/smb.conf \
 && mkdir -p /shared /var/lib/samba/private

COPY entrypoint.sh /usr/local/bin/ps-samba-entrypoint
RUN chmod 0755 /usr/local/bin/ps-samba-entrypoint

EXPOSE 445
VOLUME ["/shared"]

# Healthy = smbd answers an anonymous share listing on loopback.
HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --start-interval=2s --retries=3 \
    CMD smbclient -L //127.0.0.1 -N -m SMB3 >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/sbin/tini", "--", "/usr/local/bin/ps-samba-entrypoint"]
