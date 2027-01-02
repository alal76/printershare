#!/usr/bin/env bash
# ============================================================================
# fix-imagemagick-policy.sh — let scanservjs build PDFs with ImageMagick.
#
# scanservjs assembles multi-page PDFs with `convert @- scan-0000.pdf`
# (the page list is read from stdin via ImageMagick's "@file" syntax).
# Debian's ImageMagick security policy ships / gains via updates:
#     <policy domain="path" rights="none" pattern="@*"/>
#     <policy domain="coder" rights="none" pattern="PDF" />
# which makes every PDF scan fail with
#     "attempt to perform an operation not allowed by the security policy `@-'".
#
# This script comments out the "@*" path rule and grants read|write to the
# PDF coder. Idempotent; keeps a one-off backup next to the policy file.
# Safe to run repeatedly (installers + printershare-hotplug.sh call it).
#
# Usage:        sudo scripts/fix-imagemagick-policy.sh      (no arguments)
# Environment:  none.
# Exit codes:   always 0 (a host without ImageMagick is simply a no-op).
# Side effects: edits /etc/ImageMagick-{6,7}/policy.xml in place (root
#               required), creates <policy>.pre-printershare once, logs
#               to syslog with tag "printershare" when something changed.
# Security note: only the two rules scanservjs needs are relaxed; all other
# ImageMagick policy restrictions (e.g. PS/EPS coders) are left untouched.
# ============================================================================
set -euo pipefail

changed=0
for policy in /etc/ImageMagick-6/policy.xml /etc/ImageMagick-7/policy.xml; do
    [[ -f "$policy" ]] || continue
    needs=0
    grep -qE '^[[:space:]]*<policy domain="path" rights="none" pattern="@\*"[[:space:]]*/>' "$policy" && needs=1
    grep -qE '^[[:space:]]*<policy domain="coder" rights="none" pattern="PDF"[[:space:]]*/>' "$policy" && needs=1
    [[ "$needs" == "1" ]] || continue
    cp -n "$policy" "$policy.pre-printershare" 2>/dev/null || true
    sed -i -E \
        -e 's|^([[:space:]]*)(<policy domain="path" rights="none" pattern="@\*"[[:space:]]*/>)|\1<!-- disabled by printershare (scanservjs uses convert @-): \2 -->|' \
        -e 's|^([[:space:]]*)<policy domain="coder" rights="none" pattern="PDF"([[:space:]]*)/>|\1<policy domain="coder" rights="read \| write" pattern="PDF"\2/>|' \
        "$policy"
    changed=1
    logger -t printershare "fix-imagemagick-policy: updated $policy" 2>/dev/null || true
done
[[ "$changed" == "1" ]] && echo "ImageMagick policy updated for scanservjs PDF output" || true
exit 0
