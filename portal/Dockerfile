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
# .env and docker-compose.yml are mounted under /config, scans at /scans
# (read-write: post-processing, duplex, combine and delete write there),
# portal-data at /app/data, rclone-config, and drivers at /drivers.
# Build args: WITH_OCR / OCR_LANGS (optional OCR variant, see below).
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

# qpdf + poppler-utils: duplex interleave, blank-page removal, PDF combine
# (pdfunite). Small (~10 MB with libraries), so always installed.
RUN apk add --no-cache curl rclone qpdf poppler-utils

# Optional OCR (searchable PDFs, deskew, auto-rotate): ocrmypdf pulls in
# Python, Ghostscript and Tesseract, roughly +450 MB (772 MB → 1.22 GB), so it is a build
# arg. Build with:  docker compose build --build-arg WITH_OCR=true portal
# (or PORTAL_WITH_OCR=true in .env). OCR_LANGS are Tesseract language packs
# (Alpine tesseract-ocr-data-<lang>), space-separated, e.g. "eng deu fra";
# SCAN_OCR_LANGUAGES selects which of them are used (default eng).
ARG WITH_OCR=false
ARG OCR_LANGS="eng"
RUN if [ "$WITH_OCR" = "true" ]; then \
      pkgs="ocrmypdf tesseract-ocr"; \
      for l in $OCR_LANGS; do \
        case "$l" in *[!a-z_]*|"") echo "bad OCR language: $l" >&2; exit 1 ;; esac; \
        pkgs="$pkgs tesseract-ocr-data-$l"; \
      done; \
      apk add --no-cache $pkgs && ocrmypdf --version; \
    fi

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

ENV SCAN_OCR_LANGUAGES=eng

# /health is the cheap unauthenticated liveness stub in server/app.js
# (the full probe is /api/v1/health).
HEALTHCHECK --interval=30s --timeout=10s --start-period=15s --retries=3 \
    CMD curl -sf http://localhost:3000/health || exit 1

# 3000/tcp: Express (API + SPA); normally reached through nginx on :80.
EXPOSE 3000

CMD ["node", "server/index.js"]
