# Changelog

All notable changes to PrinterShare. Versions follow [SemVer](https://semver.org/).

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

### Changed
- README is now a short front page; long sections moved into `docs/`.
- Third-party images are pinned to exact versions. `dperson/samba` (unmaintained) is
  replaced by `dockurr/samba`, and `erichough/nfs-server` (unmaintained) by its
  drop-in fork `obeoneorg/nfs-server`.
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
- The portal's auth middleware now honours runtime auth toggles.

### Upgrade notes (Docker)
- Samba now requires the configured user (`SAMBA_USER`/`SAMBA_PASS`); guest access
  to the scans share is no longer enabled.
- If you set `CUPS_EXTRA_PACKAGES`, run `docker compose build cups` after pulling.
- Remove `CLOUDFLARE_TUNNEL_TOKEN` from `.env`. A leftover `ps-cloudflared`
  container can be removed with `docker compose up -d --remove-orphans`.

## [1.2.0]
- Earlier history: see the git log.
