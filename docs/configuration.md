<!-- Beta test version v1.3.0 -->
# Configuration

## Environment variables

| Variable | Default | Description |
|---|---|---|
| `PORTAL_AUTH` | `true` (installers/.env.example) | Enable portal login (`false` only for trusted private LAN) |
| `PORTAL_USER` | `admin` | Portal admin username |
| `PORTAL_PASS` | `changeme` | Portal admin password — **always change on first login** |
| `PORTAL_SECRET` | — | HMAC session secret — generate with `openssl rand -hex 32` |
| `PORTAL_SECURE_COOKIES` | — | Set `true` to force `Secure` cookie flag behind an HTTPS proxy |
| `PORTAL_PORT` | `3000` | Portal Express port |
| `NGINX_HTTP_PORT` | `80` | nginx HTTP port |
| `NGINX_HTTPS_PORT` | `443` | nginx HTTPS port |
| `CUPS_HOST` | `cups` | CUPS hostname |
| `CUPS_PORT` | `631` | CUPS port |
| `SAMBA_PASS` | — | Samba share password |
| `SAMBA_WORKGROUP` | `WORKGROUP` | Samba workgroup |
| `SAMBA_SHARE` | `scans` | Samba share name |
| `NFS_ALLOWED_SUBNET` | `192.168.0.0/16` | Allowed NFS client CIDR |
| `SCANS_PATH` | `/scans` | Scan files directory |
| `SCANS_RETENTION_DAYS` | `14` | Scan files older than this are deleted daily; `0` = keep forever |
| `LOG_LEVEL` | `info` | `debug`, `info`, `warn`, or `error` — takes effect on next restart |
| `LOG_FORMAT` | text | Set `json` for one JSON object per log line (log shipping/aggregation) |
| `SCANSERVJS_URL` | auto | Override scanservjs URL |
| `RCLONE_GDRIVE_REMOTE` | — | rclone remote name for Google Drive |
| `RCLONE_ONEDRIVE_REMOTE` | — | rclone remote name for OneDrive |
| `TAILSCALE_AUTH_KEY` | — | Tailscale auth key for VPN |
| `PORTAL_PUBLIC_SETUP` | `false` | `true` lets unauthenticated LAN guests open the Drivers & setup page and its read-only download endpoints — see [drivers-and-setup.md](drivers-and-setup.md) |
| `PRINTERSHARE_HOST` | — | Host name or IP written into generated installers; empty = the address the visitor used |
| `CUPS_PUBLIC_PORT` | `631` | CUPS port clients use in generated printer URLs |
| `DRIVERS_DIR` | `/var/lib/printershare/drivers` | Admin-managed vendor driver files (`<queue>/<os>/<file>`); Docker maps `DRIVERS_HOST_PATH` to it |
| `PRINTERSHARE_VERSION` | current release | Docker only: tag of the published `ghcr.io` images to pull |

- Native/LXC install reads from `/etc/printershare/portal.env`
- Docker reads `.env` in the repository root (template: [`.env.example`](../.env.example))
- Settings → *Advanced* in the portal edits the allow-listed keys

## Setup Wizard

The wizard runs automatically on first visit and guides you through 7 steps:

1. **Prerequisites** — Verifies USB device visibility
2. **USB Detection** — Identifies printer/scanner, applies device quirks
3. **Passwords** — Sets portal admin password and Samba share password
4. **Network** — Configures HTTPS port and CUPS connection
5. **Cloud** — Optional rclone remote for scan auto-upload
6. **Remote Access** — Optional Tailscale auth key (a browser-based Tailscale login, no auth
   key needed, is also available afterward from Settings → Tailscale)
7. **Confirm** — Starts all services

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
