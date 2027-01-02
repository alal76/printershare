<!-- Beta test version v1.3.0 -->
# Configuration

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `PORTAL_AUTH` | `true` (installers/.env.example) | Enable portal login (`false` only for trusted private LAN) |
| `PORTAL_USER` | `admin` | Portal admin username |
| `PORTAL_PASS` | `changeme` | Portal admin password. The Security step refuses to finish until it is replaced with a strong one |
| `PORTAL_SECRET` | — | HMAC session secret — generate with `openssl rand -hex 32` |
| `PORTAL_SESSION_TTL` | `28800` | Session lifetime in seconds (token and cookie), clamped to 300 – 2592000 |
| `TRUST_PROXY` | loopback + `PS_NGINX_IP` | Comma-separated addresses/CIDRs (or `loopback`) whose `X-Forwarded-For` the portal trusts. Never `true` |
| `PS_NETWORK_SUBNET` / `PS_PORTAL_IP` / `PS_NGINX_IP` | `172.30.57.0/24` / `.10` / `.11` | Docker only: fixed compose network and container addresses. CUPS allows only this subnet (and `/admin` only the two containers). Change all three if the subnet collides with one of yours |
| `PORTAL_SECURE_COOKIES` | — | Set `true` to force `Secure` cookie flag behind an HTTPS proxy |
| `PORTAL_PORT` | `3000` | Portal Express port |
| `NGINX_HTTP_PORT` | `80` | nginx HTTP port |
| `NGINX_HTTPS_PORT` | `443` | nginx HTTPS port |
| `CUPS_HOST` | `cups` | CUPS hostname |
| `CUPS_PORT` | `631` | CUPS port |
| `SAMBA_USER` | `scanner` | Samba user that owns the scans share |
| `SAMBA_PASS` | generated | Samba password. Required unless `SAMBA_GUEST=true`; `make setup` and the Security step generate one if it is empty or weak |
| `SAMBA_WORKGROUP` | `WORKGROUP` | Samba workgroup |
| `SAMBA_SHARE` | `scans` | Samba share name |
| `ALLOWED_NETWORKS` | — (set by the Security step) | Comma-separated CIDR allow-list for CUPS, Samba, NFS and AirSane, e.g. `192.168.1.0/24`. Replaces the old `NFS_ALLOWED_SUBNET` |
| `GUEST_PRINTING` | `false` | `true` = anonymous IPP printing from `ALLOWED_NETWORKS`; `false` = CUPS asks for `PRINT_USER`/`PRINT_PASS` (see [SECURITY.md](../SECURITY.md#authenticated-printing-and-driverless-clients)) |
| `PRINT_USER` / `PRINT_PASS` | `printer` / generated | Print login used when guest printing is off |
| `CUPS_ADMIN_PASS` | generated | Password of the CUPS web-admin user inside the Docker cups container (random if empty) |
| `GUEST_SCANNING` | `false` | `true` opens `/scanner/` and eSCL (AirSane) to `ALLOWED_NETWORKS` without login |
| `SAMBA_GUEST` | `false` | `true` allows passwordless access to the scans share |
| `NFS_ENABLED` | `false` | Export the scans folder over NFS (Docker: adds the `nfs` profile) |
| `NFS_READONLY` | `true` | NFS export is read-only unless set to `false` |
| `SECURITY_CONFIGURED_AT` | — | Timestamp of the last Security step apply (informational) |
| `SCANS_PATH` | `/scans` | Scan files directory |
| `SCAN_OCR_LANGUAGES` | `eng` | Tesseract languages for OCR, `+`-separated (e.g. `eng+deu`); they must be installed ([scanning.md](scanning.md#ocr)) |
| `SCAN_PROCESS_CONCURRENCY` | `1` | Parallel post-processing jobs (OCR, clean-up, blank removal), 1–4 |
| `SCAN_PROCESS_TIMEOUT_SEC` | `600` | Per-job time limit (30–3600 s); on timeout the original scan is kept |
| `PAPERLESS_CONSUME_DIR` | — | Optional separate Paperless consume folder for the scanner-button "Paperless" destination |
| `PORTAL_IMAGE` | `portal` | Docker: `portal-ocr` pulls the portal image with OCR tools |
| `PORTAL_WITH_OCR` / `PORTAL_OCR_LANGS` | `false` / `eng` | Docker: build the portal with OCR (`docker compose build portal`) and these Tesseract language packs |
| `SCANS_RETENTION_DAYS` | `14` | Scan files older than this are deleted daily; `0` = keep forever |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` — takes effect on next restart |
| `LOG_FORMAT` | text | Set `json` for one JSON object per log line (log shipping/aggregation) |
| `SCANSERVJS_URL` | auto | Override scanservjs URL |
| `RCLONE_ENABLED` | — | Cloud Backup step: `0` disables uploads, `1` enables |
| `RCLONE_PROVIDER` | — | Cloud Backup step: `dropbox`, `gdrive`, `onedrive` or `s3`; uploads go only to that remote. Empty = every configured Google Drive / OneDrive remote (legacy) |
| `RCLONE_BUCKET` | `Scans` | Destination path/bucket on the remote; files land in `<path>/YYYY-MM-DD/` |
| `RCLONE_GDRIVE_REMOTE` | — | rclone remote name for Google Drive |
| `RCLONE_ONEDRIVE_REMOTE` | — | rclone remote name for OneDrive |
| `PRINTERSHARE_TAILSCALE_HOST` | auto | Host name (or IP, no port) used for the *Away, over Tailscale* installers and AirPrint profiles on Drivers & setup. Default: the MagicDNS name from `tailscale status --json`, else the Tailscale IP |
| `SATELLITE_ALLOWED_NETWORKS` | Tailscale ranges + loopback | CIDRs allowed to call the satellite API (`/api/v1/satellite/*`); see [satellite.md](satellite.md) |
| `PRINTERSHARE_ESCL_PORT` | — | eSCL port of this site's scanner (AirSane: `8090`) that satellites relay to; empty = printers only |
| `SATELLITE_ANNOUNCE_IPPS` | `false` | `true` = satellites also announce `_ipps._tcp` (only if CUPS serves TLS) |
| `TAILSCALE_AUTH_KEY` | — | Tailscale auth key for VPN |
| `PORTAL_PUBLIC_SETUP` | `false` | `true` lets unauthenticated LAN guests open the Drivers & setup page and its read-only download endpoints — see [drivers-and-setup.md](drivers-and-setup.md) |
| `PRINTERSHARE_HOST` | — | Host name or IP written into generated installers; empty = the address the visitor used |
| `CUPS_PUBLIC_PORT` | `631` | CUPS port clients use in generated printer URLs |
| `DRIVERS_DIR` | `/var/lib/printershare/drivers` | Admin-managed vendor driver files (`<queue>/<os>/<file>`); Docker maps `DRIVERS_HOST_PATH` to it |
| `PRINTERSHARE_VERSION` | current release | Docker only: tag of the published `ghcr.io` images to pull |

- Native/LXC install reads from `/etc/printershare/portal.env`
- Docker reads `.env` in the repository root (template: [`.env.example`](../.env.example))
- Settings in the portal edits the allow-listed keys. The security keys above are
  written by the Security step (Settings → Security), which also applies them to the
  service configuration. Editing them by hand in `.env` only takes effect on Docker
  after `docker compose up -d`, and on native installs after re-running the step.

## Setup Wizard

The wizard runs automatically on first visit and guides you through these steps:

1. **Prerequisites** — Verifies the portal can reach its services
2. **Detect Devices** — Identifies printer/scanner, applies device quirks
3. **Install Drivers** — Installs missing drivers for the detected devices
4. **Set Passwords** — Samba share password and portal session secret
5. **Network Options** — HTTPS port
6. **Security** (mandatory) — strong admin password, auth on, allowed client networks,
   and per-service guest opt-ins, with a review screen before applying. See
   [SECURITY.md](../SECURITY.md#default-deny-posture-and-the-security-step). You can run it
   again at Settings → Security.
7. **Cloud Backup** / 8. **Authenticate Cloud** — Optional rclone remote for scan auto-upload
9. **Remote Access** — Optional Tailscale auth key (a browser-based Tailscale login, no auth
   key needed, is also available afterward from Settings → Tailscale)
10. **Review & Build** — Writes the configuration and starts all services

## Scanning options

The portal scan page provides:

| Setting | Options |
|---|---|
| **Format** | PDF (High / Medium / Low / Lossless), JPEG (High / Med / Low), PNG, TIFF, OCR→PDF, OCR→text |
| **Resolution** | 150 / 300 / 600 / 1200 dpi |
| **Color mode** | Color, Grayscale, Line Art (B&W) |
| **Source** | Flatbed, ADF |
| **Multi-page PDF** | Flatbed: scan pages one by one, combine to single PDF on finish |
| **ADF auto-feed** | Select ADF + multi-page → single request feeds all pages automatically |
| **Image filters** | Auto-contrast, auto-levels, threshold, blur, more-contrast |

Available format choices are automatically filtered against the scanner's actual capabilities
at page load.
