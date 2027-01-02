#!/usr/bin/env bash
# Beta test version v1.3.0
# ────────────────────────────────────────────────────────────────
# deploy.sh — Pull latest code and restart the PrinterShare portal (native/LXC only)
#
# Usage:
#   ./scripts/deploy.sh        (run from the repository root, as root)
#
# Steps: git pull --ff-only → rebuild the Vue portal (npm ci + build, then
# copy dist/ to portal/public/ which the Express server serves) → restart
# printershare-portal.service → run health-check.sh against it.
#
# Environment variables: none of its own; PORTAL_HOST / PORTAL_PORT are
# passed through to health-check.sh.
#
# Exit codes:
#   0 — deployed and healthy
#   1 — service unit missing, health check failed, or any step failed
#       (set -euo pipefail; git refuses non-fast-forward pulls)
#
# Side effects: updates the git checkout, replaces portal/node_modules and
# portal/public, restarts the portal service (brief portal downtime; CUPS
# printing itself is unaffected).
#
# Note: the `cd portal` and `git pull` steps use the current directory,
# not REPO_ROOT, so the script must be started from the repo root.
# ────────────────────────────────────────────────────────────────

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

echo "==> Pulling latest changes..."
git pull --ff-only

echo "==> Building portal assets..."
(cd portal && npm ci --silent && npm run build && rm -rf public && cp -r dist public)

# Check for systemd unit. `systemctl cat` exits non-zero if the unit
# doesn't exist and needs no pipe — piping to `grep -q` here is a classic
# pipefail trap: -q can close its stdin as soon as it matches, SIGPIPEing
# the writer, which pipefail then reports as a failure even though the
# check actually succeeded (intermittent, since it depends on scheduling).
if ! systemctl cat printershare-portal.service &>/dev/null; then
  echo "ERROR: printershare-portal.service not found. This deploy script only supports native/LXC deployments." >&2
  exit 1
fi

echo "==> Restarting printershare-portal service..."
systemctl restart printershare-portal

sleep 5

"${SCRIPT_DIR}/health-check.sh"

echo "==> Deployment complete."
