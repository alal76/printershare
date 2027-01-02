# Beta test version v1.3.0
# ============================================================================
# portal/Dockerfile — PrinterShare web portal (Vue SPA + Express API),
# legacy Docker mode. Native/LXC installs run the same code directly under
# systemd (printershare-portal.service) instead.
#
# Three stages:
#   1. builder       full npm install + `vite build` → /app/dist
#   2. docker-tools  only used as a source for the docker + compose binaries
#   3. runtime       node:26-alpine with production deps, the built SPA in
#                    ./public and the Express server in ./server
#
# Runtime expectations (docker-compose.yml): /var/run/docker.sock is mounted
# so the portal can restart/inspect the sibling containers (hence the docker
# CLI — note this gives the portal root-equivalent control of the host);
# .env and docker-compose.yml are mounted under /config, scans read-only at
# /scans, portal-data at /app/data, rclone-config, and drivers at /drivers.
# ============================================================================
# ── Stage 1: Build Vue frontend ────────────────────────────────────────────────
FROM node:26-alpine AS builder
WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY . .
RUN npm run build

# ── Stage 2: Pull docker+compose binaries from official image ──────────────────
FROM docker:29-cli AS docker-tools

# ── Stage 3: Runtime ───────────────────────────────────────────────────────────
FROM node:26-alpine

# Docker CLI + Compose plugin (copied from official docker:cli image)
COPY --from=docker-tools /usr/local/bin/docker /usr/local/bin/docker
COPY --from=docker-tools /usr/local/libexec/docker/cli-plugins/docker-compose /usr/local/libexec/docker/cli-plugins/docker-compose

RUN apk add --no-cache curl rclone

WORKDIR /app

# Production dependencies only
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev

# Built Vue SPA
COPY --from=builder /app/dist ./public

# Express backend
COPY server/ ./server/

# Mount points: /app/data = portal state (wizard/scanner prefs),
# /scans = scan output, /config = the stack's .env + compose file.
RUN mkdir -p /app/data /scans /config

ENV NODE_ENV=production
ENV PORT=3000

# /health is the cheap unauthenticated liveness stub in server/app.js
# (the full probe is /api/v1/health).
HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD curl -sf http://localhost:3000/health || exit 1

# 3000/tcp: Express (API + SPA); normally reached through nginx on :80.
EXPOSE 3000

CMD ["node", "server/index.js"]
