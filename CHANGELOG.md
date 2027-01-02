# Changelog

All notable changes to PrinterShare. Versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Added
- **Use over Tailscale** on Drivers & setup: installers, addresses and profiles
  built for the server's Tailscale name (`PRINTERSHARE_TAILSCALE_HOST`, else the
  MagicDNS name from `tailscale status --json`, else the Tailscale IP), with a
  clear note that Bonjour/mDNS does not work over Tailscale.
- **iPhone/iPad AirPrint profile**: `GET /api/v1/setup/printers/:queue/airprint.mobileconfig`
  (LAN and `?via=tailscale` variants), unsigned, validated and XML-escaped.
- **Remote use & setup** guide (`/help`): plain-language steps per OS, a
  compatibility table, a QR code that opens `/setup` on a phone, print-friendly.
- ChromeOS tab (Chromebooks were detected as Linux), iPadOS detection for
  desktop-mode iPads, full Android instructions (Default Print Service, add by
  address, Mopria, Samsung / Fire), Windows on ARM / older Windows 10 notes.
- Tablet layout: icon rail at 768–1023px; phones get a **More** menu in the
  bottom bar for Sharing, Drivers & setup, Help, Documents and Settings.
- Playwright: layout/overflow test for every main route at 360/768/1280px;
  iPad, iPad Pro 11, Galaxy Tab S4, Firefox, WebKit and Edge projects in the
  nightly/manual `e2e-extended` workflow.

- **Satellite sites** (`PRINTERSHARE_ROLE=satellite`, docs/satellite.md): a
  small box at a second location re-announces the main site's printers
  (`_ipp`/`_ipps` with AirPrint TXT) and scanner (`_uscan`) on its LAN via
  avahi, relays IPP/eSCL over Tailscale with fixed targets, shares its own
  printers back (re-resolved by MAC / mDNS when DHCP addresses change) and
  serves a status page + `/healthz`. Native installer
  (`scripts/install-satellite.sh`, hardened systemd units + health timer) and
  a slim multi-arch image (`portal/Dockerfile.satellite`, amd64/arm64/arm/v7,
  `docker-compose.satellite.yml`).
- **Sites** page (`/sites`): pair satellites with one-time tokens (hashed,
  15 min), see online state, last contact, announcements and relays, and add
  shared-back printers as CUPS queues in one click.

- **Scanning** ([docs/scanning.md](docs/scanning.md)):
  - scan presets (Receipt, Document, Photo, Custom and up to 20 of your own),
    stored server-side, one tap to scan;
  - background post-processing queue: OCR to searchable PDF (ocrmypdf +
    Tesseract, `SCAN_OCR_LANGUAGES`), deskew, auto-rotate and conservative
    blank-page removal. Concurrency and timeout are bounded, and the original
    scan is kept if a step fails;
  - double-sided scanning with a single-sided ADF: scan fronts, flip the
    stack, scan backs, then interleave, with a page-order preview and
    Keep/Undo. Unequal page counts give a clear error;
  - physical scanner button via scanbd: detects buttons through SANE, maps
    them to a preset and destination (Scans folder, sub-folder, Paperless),
    generates the scanbd config, and ships a token-authenticated trigger
    script (`scripts/scanbd/printershare-button.sh`).
- `scripts/vendor-drivers.sh`: optional checksum-verified install of vendor
  scanner drivers (brscan4, epsonscan2) from the vendor's download.
- Optional `portal-ocr` image variant (`PORTAL_IMAGE=portal-ocr`) and
  `WITH_OCR` / `OCR_LANGS` build args. OCR adds about 450 MB (measured in CI: 772 MB → 1.22 GB), so the
  default image stays without it. CI smoke-tests blank removal, duplex and
  OCR with the real tools.

### Changed
- **Dependency majors** (supersedes the Dependabot PRs): Express 5, Pinia 4,
  Vue Router 5, @vueuse/core 15, Vite 8 (Rolldown) with @vitejs/plugin-vue 6,
  Vitest 5 (`test.projects` in `vitest.config.ts` replaces the workspace file),
  jsdom 31, ESLint 10 with @eslint/js 10 and eslint-plugin-vue 10.
- Express 5: SPA fallback uses the `/{*splat}` route syntax; a final error
  handler returns JSON (400 for malformed JSON bodies, 500 without a stack
  trace) for errors and rejected async handlers; routes tolerate an absent
  `req.body`.
- **Node.js 22.12+ is now required** to build the portal (Vitest 5, jsdom 31,
  Vite 8). CI runs on Node 24 and 26; the native and Proxmox installers
  install Node 24 LTS and upgrade anything older than 22.
- Base images: `node:26-alpine` (portal, satellite), `docker:29-cli`,
  `ubuntu:26.04` (CUPS, ipp-usb; `cups-pdf` is now `printer-driver-cups-pdf`),
  scanservjs 3.3.0. CI now also smoke-tests the satellite and CUPS images.

- Docker: the portal mounts the Scans folder read-write (post-processing,
  duplex), and its image now includes `qpdf` and `poppler-utils`. This also
  fixes PDF combine (`pdfunite` was missing) and delete (read-only mount).
- Device quirks: `brscan4`, `epsonscan2` and `libsane-epson2` are not in the
  Debian/Ubuntu archive. They moved out of the apt package lists; the first
  two are now `scan.vendor_packages`, and the epson2 backend is part of
  `libsane1`.
- Portal dependencies: dropped the unused `@vueuse/core`, upgraded vue-tsc 3
  and multer 2. `npm audit` is clean.
- CI: the container smoke job is now called "Container smoke tests (Samba,
  NFS, satellite, CUPS, scan processing)".

### Fixed
- Loading or reloading `/scan` opened scanservjs instead of the portal's Scan
  page (nginx answered `/scan` with a redirect to its `/scan/` location, and
  vite preview proxied it). scanservjs now lives under **`/scanner/`**
  (still login-gated); old `/scan/…` links redirect there.
- `POST /api/v1/wizard/rclone-auth` no longer passes the OAuth token (or S3
  keys) on the `rclone config create` command line, where other local users
  could read it from the process list. The remote is written straight into
  rclone's config file (mode 0600, atomic replace).
- No horizontal overflow on phones: device rows wrap, long names and URLs break.

## [1.3.0] — 2027-01-02

### Added
- **Drivers & setup page** (`/setup`) and `/api/v1/setup` endpoints: every shared
  printer and scanner, with per-OS downloads. Windows 10/11 gets PowerShell + `.bat`
  installers (IPP directed discovery, then the Microsoft IPP Class Driver, then the
  Microsoft PS Class Driver). macOS and Linux get `.sh` installers (`lpadmin`, IPP
  Everywhere, generic PostScript fallback, optional PPD). There are also PPD
  downloads, driverless instructions for iOS/Android, and per-OS scanner
  instructions. The page opens on the visitor's OS automatically.
- Admin-managed vendor driver files (`DRIVERS_DIR/<queue>/<os>/`) and vendor
  download links (`vendor_drivers` in the quirks catalogue), shown on the setup page.
- `PORTAL_PUBLIC_SETUP` (opt-in) lets LAN guests use the setup page without a login;
  `PRINTERSHARE_HOST` / `CUPS_PUBLIC_PORT` control the addresses in generated installers.
- Multi-arch (amd64 + arm64) images for portal, cups, ipp-usb and scanservjs,
  published to ghcr.io on release; `docker-compose.yml` pulls them, with `build:` as fallback.
- `LICENSE` (MIT), `CHANGELOG.md`, `docs/` folder, a generated "Supported & tested
  devices" table (`scripts/gen-device-table.mjs`, checked in CI), and `docs/esp32.md`.
- Tested devices recorded in the catalogue: Samsung SCX-3400 (USB, print + scan) and
  Xerox WorkCentre 3025 (network, IPP).

- **Security step** in the setup wizard (mandatory, re-runnable at Settings → Security):
  strong admin password, auth forced on, allowed client networks (`ALLOWED_NETWORKS`,
  pre-filled from the detected LAN), Tailscale-first remote access advice, and explicit
  per-service guest opt-ins (`GUEST_PRINTING`, `GUEST_SCANNING`, `SAMBA_GUEST`,
  `NFS_ENABLED`/`NFS_READONLY`, `PORTAL_PUBLIC_SETUP`), all off by default. A review
  screen shows the rendered `cupsd.conf`, Samba share, exports and AirSane config before
  applying; applying is idempotent in native and Docker mode. `/api/v1/security`
  endpoints, plus a posture card on the Settings page.
- nginx `auth_request` gate (`/api/v1/auth/verify`) for the web scan UI (`/scan/`) and,
  natively, the eSCL proxy (`/escl/`).
- In-repo `samba` and `nfs` images (pinned Alpine base, env-driven config, Docker
  healthchecks), published multi-arch with the other images and smoke-tested in CI.
- `.github/dependabot.yml` for Docker images, portal npm packages and GitHub Actions (weekly).
- Inline documentation (file headers and JSDoc) across the portal, scripts and Dockerfiles.

### Changed
- README is now a short front page; long sections moved into `docs/`.
- Third-party images are pinned to exact versions. The unmaintained `dperson/samba`
  and `erichough/nfs-server` images are replaced by the in-repo `samba` and `nfs`
  images (see docs/deployment.md for why not `dockurr/samba` / `obeoneorg/nfs-server`).
- `NFS_ALLOWED_SUBNET` is replaced by `ALLOWED_NETWORKS`; the Network wizard step no
  longer asks for it.
- The installers no longer export the scans folder over NFS to everyone (`*`), and
  AirSane defaults to loopback only.
- scanservjs listens on loopback only (reached through nginx).
- CI builds every Dockerfile (plus an arm64 smoke build) and shellchecks the client scripts.

### Removed
- The Cloudflare Tunnel profile (`cloudflared`, `CLOUDFLARE_TUNNEL_TOKEN`) and its UI.
  Publishing a printer/scanner portal to the internet is a bad default; use Tailscale
  (see `docs/remote-access.md`).

### Fixed
- `clients/client-linux.sh` and `client-macos.sh` used `lpadmin -h <server>`, which
  created the queue on the server instead of the client.
- The `clients/client-windows.bat` printer option mixed incompatible `Add-Printer`
  parameter sets and always failed.
- The portal's auth middleware and `/api/v1/auth/*` now honour runtime auth toggles.
- Login rate limit could be bypassed by rotating `X-Forwarded-For`: `trust proxy`
  is now limited to our nginx and the limiter keys on the real client IP.
- The forced password change could be skipped by reloading the page: it is now
  enforced server-side (403 `password_change_required`).
- The Tailscale auth key is no longer passed on the command line
  (`--auth-key=file:` with a private temp file).
- Client scripts no longer default the Samba password to `scanner123`: they prompt
  (hidden) or let the OS prompt, and Linux uses a root-only CIFS credentials file
  instead of putting the password in `/etc/fstab`.
- The session cookie now honours `PORTAL_SESSION_TTL` (validated, 5 min – 30 days).
- `install-native.sh` no longer appends a duplicate `[Scans]` share, keeps the
  Samba password and a Security-step `cupsd.conf` on re-runs, writes a working
  native nginx site, and now builds, installs and starts the portal.
- The Virtual-XPS queue's cups-pdf hook was written out as one broken line.
- The Cloud Backup step's settings were silently dropped; they are now saved and
  used by the upload hook (provider + destination path, on/off).
- NFS paths in the client scripts work for both native and Docker installs.
- Docker mode: CUPS no longer trusts the whole `172.16.0.0/12` range; only the
  compose network, and `/admin` only from the portal and nginx containers.

### Upgrade notes
- **Run Settings → Security → Run security setup once after upgrading.** Until then
  `ALLOWED_NETWORKS` is empty and the guest toggles are at their defaults (off).
- Printing now requires the print user (`PRINT_USER`/`PRINT_PASS`) unless guest
  printing is switched on. Many Android (Mopria) and Windows IPP-class clients cannot
  authenticate; turn guest printing on if you rely on them.
- Samba requires `SAMBA_USER`/`SAMBA_PASS` (`make setup` generates one); guest access
  is opt-in via `SAMBA_GUEST`.
- NFS is off by default. Enable it in the Security step (read-only by default).
- Network eSCL scanning (AirSane) is loopback-only unless guest scanning is enabled.
- Docker: `PORTAL_AUTH` now defaults to `true`.
- Docker: `ps-network` now has a fixed subnet (`PS_NETWORK_SUBNET`, default
  `172.30.57.0/24`) and fixed portal/nginx addresses. Run `docker compose down`
  once before `up -d` so the network is recreated, and change the three `PS_*`
  values in `.env` if that subnet is already in use on your host.
- Native installs: re-run the installer to regenerate the scanservjs config with the
  loopback binding and the nginx `auth_request` gate.
- If you set `CUPS_EXTRA_PACKAGES`, run `docker compose build cups` after pulling.
- Remove `CLOUDFLARE_TUNNEL_TOKEN` from `.env`. A leftover `ps-cloudflared`
  container can be removed with `docker compose up -d --remove-orphans`.

## [1.2.0]
- Earlier history: see the git log.
