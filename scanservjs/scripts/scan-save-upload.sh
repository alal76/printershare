#!/bin/bash
# Beta test version v1.3.0
# Called by scanservjs after each scan. Uploads the file to the rclone
# remote chosen in the portal's Cloud Backup wizard step, or (legacy, when
# no provider is chosen) to every configured Google Drive / OneDrive remote.
#
# Usage: scan-save-upload.sh <path-to-file>
#
# Environment variables:
#   RCLONE_GDRIVE_REMOTE    rclone remote name for Google Drive (default gdrive)
#   RCLONE_ONEDRIVE_REMOTE  rclone remote name for OneDrive     (default onedrive)
#   RCLONE_ENABLED          0 = never upload; 1 or unset = upload
#   RCLONE_PROVIDER         dropbox | gdrive | onedrive | s3 (wizard choice)
#   RCLONE_BUCKET           destination path/bucket on that remote (default Scans)
#   PS_ENV_FILE             native installs: the three RCLONE_* keys above are
#                           read from this file when not in the environment
#                           (default /etc/printershare/portal.env)
#   (rclone reads its config from /root/.config/rclone, the rclone-config
#    volume in docker-compose.yml)
#
# Exit codes: always 0 — a missing file or a failed/unconfigured remote is
# only logged, so scanservjs never reports a finished scan as failed
# because of the cloud upload.
#
# Side effects: copies the file (never moves/deletes it) to
# <remote>:Scans/YYYY-MM-DD/ on each configured remote; network access.
# The local copy in the scans directory is left for Samba/NFS/portal.
set -euo pipefail

FILE="${1:-}"
if [[ -z "$FILE" || ! -f "$FILE" ]]; then
    echo "[upload] No file or file not found: '$FILE'" >&2
    exit 0
fi

# Native installs keep the wizard's choices in the portal env file.
PS_ENV_FILE="${PS_ENV_FILE:-/etc/printershare/portal.env}"
env_or_file() {
    local key="$1"
    if [[ -n "${!key:-}" ]]; then printf '%s' "${!key}"; return; fi
    [[ -r "$PS_ENV_FILE" ]] && grep -m1 "^${key}=" "$PS_ENV_FILE" | cut -d= -f2- | tr -d '"'"'" || true
}
RCLONE_ENABLED="$(env_or_file RCLONE_ENABLED)"
RCLONE_PROVIDER="$(env_or_file RCLONE_PROVIDER)"
RCLONE_BUCKET="$(env_or_file RCLONE_BUCKET)"

if [[ "$RCLONE_ENABLED" == "0" ]]; then
    echo "[upload] Cloud backup disabled — skipping"
    exit 0
fi

FILENAME="$(basename "$FILE")"
GDRIVE_REMOTE="${RCLONE_GDRIVE_REMOTE:-gdrive}"
ONEDRIVE_REMOTE="${RCLONE_ONEDRIVE_REMOTE:-onedrive}"
BASE_DIR="${RCLONE_BUCKET:-Scans}"
BASE_DIR="${BASE_DIR%/}"
UPLOAD_DIR="${BASE_DIR}/$(date +%Y-%m-%d)"

upload_to_remote() {
    local remote="$1"
    if rclone listremotes 2>/dev/null | grep -qE "^${remote}:"; then
        echo "[upload] Uploading '$FILENAME' to ${remote}:${UPLOAD_DIR}/ ..."
        if rclone copy "$FILE" "${remote}:${UPLOAD_DIR}/" \
                --log-level INFO --timeout 60s --retries 3; then
            echo "[upload] OK: ${remote}"
        else
            echo "[upload] FAILED: ${remote}" >&2
        fi
    else
        echo "[upload] Remote '${remote}' not configured — skipping" >&2
    fi
}

case "$RCLONE_PROVIDER" in
    gdrive)   upload_to_remote "$GDRIVE_REMOTE" ;;
    onedrive) upload_to_remote "$ONEDRIVE_REMOTE" ;;
    dropbox)  upload_to_remote dropbox ;;
    s3)       upload_to_remote s3 ;;
    *)        # No provider chosen (older installs): every configured default remote.
              upload_to_remote "$GDRIVE_REMOTE"
              upload_to_remote "$ONEDRIVE_REMOTE" ;;
esac
echo "[upload] Done."
