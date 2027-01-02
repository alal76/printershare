<!-- Beta test version v1.3.0 -->
# API reference

All routes under `/api/v1/` except `/auth/*` and `/health` require a valid session cookie
(set by `POST /api/v1/auth/login`).

| Method | Path | Description |
|---|---|---|
| `POST`   | `/auth/login` | Login → sets `ps_session` cookie; returns `mustChangePassword` |
| `POST`   | `/auth/change-password` | Change password (required on first login with `changeme`) |
| `POST`   | `/auth/logout` | Invalidate session |
| `GET`    | `/health` | Service health check (unauthenticated) |
| `GET`    | `/system/info` | Host system info |
| `GET`    | `/devices` | USB devices + CUPS printers + SANE scanners |
| `GET`    | `/devices/drivers?q=…` | Search the installed driver/PPD catalogue |
| `POST`   | `/devices/printer` | Add a printer — `ipp(s)://`, `socket://`, `lpd://`, or `usb://`; optional `driver` override |
| `POST`   | `/devices/printer/auto-add` | Register a detected USB printer by vid:pid |
| `DELETE` | `/devices/printer/:name` | Remove a printer from CUPS |
| `POST`   | `/devices/printer/:name/default` | Set as the system default printer |
| `POST`   | `/devices/printer/:name/ppd` | Apply an uploaded vendor `.ppd` file |
| `POST`   | `/devices/printer/:name/test` | Print a test page |
| `POST`   | `/devices/scanner/default` | Set the portal's preferred default scanner |
| `GET`    | `/devices/scanner/network` | List statically-configured network scanners |
| `POST`   | `/devices/scanner/network` | Register a network scanner outside the mDNS broadcast domain |
| `DELETE` | `/devices/scanner/network/:name` | Remove a static network scanner entry |
| `GET`    | `/scans` | List scan files |
| `GET`    | `/scans/context` | Scanner device capabilities proxied from scanservjs |
| `GET`    | `/scans/:filename` | Download a scan file |
| `DELETE` | `/scans/:filename` | Delete a scan file |
| `POST`   | `/scans/combine` | Merge single-page PDFs into one via `pdfunite` |
| `POST`   | `/scans/run` | Run a scan; optional `presetId` and `processing: { ocr, deskew, rotate, removeBlank, blankThreshold }` queue post-processing (response includes `job`) |
| `POST`   | `/scans/process` | Queue post-processing for a saved scan `{ file, processing }` → 202 `{ job }` |
| `GET`    | `/scans/jobs` | Recent post-processing jobs (`queued`/`running`/`done`/`skipped`/`failed`) |
| `GET`    | `/scans/capabilities` | Installed tools: `{ ocr, blank, duplex, languages, defaultLanguages }` |
| `POST`   | `/scans/duplex` | Interleave `{ fronts, backs }` (backs reversed) → `{ name, pages, order }`; 400 with `{ fronts, backs }` counts when they differ |
| `GET`/`POST` | `/scans/presets` | List (`{ presets, options }`) / create scan presets |
| `PUT`/`DELETE` | `/scans/presets/:id` | Edit a preset / delete a custom one or reset a built-in |
| `GET`/`PUT` | `/scans/buttons` | Scanner-button mapping + generated scanbd config |
| `GET`    | `/scans/buttons/detect` | Buttons the scanner reports via SANE (`scanimage -A`) |
| `POST`   | `/scanner-button` | scanbd trigger; no session, needs `X-PrinterShare-Button-Token` ([scanning.md](scanning.md#physical-scanner-button)) |
| `GET`    | `/printer/queue` | CUPS print queue + status |
| `POST`   | `/printer/print` | Upload and print a file |
| `GET`    | `/settings` | Read configuration (secrets redacted) |
| `PATCH`  | `/settings` | Update configuration |
| `POST`   | `/settings/tailscale/login` | Start interactive Tailscale login (no auth key) — returns a login URL |
| `POST`   | `/settings/tailscale/logout` | Disconnect Tailscale |
| `GET`    | `/wizard/state` | Wizard completion state |
| `POST`   | `/wizard/state` | Update wizard step |
| `POST`   | `/wizard/build` | Build and start all services |
| `POST`   | `/wizard/reset` | Reset wizard state |
| `GET`    | `/wizard/quirks?vidpid=…` | Per-device driver hints |
| `GET`    | `/wizard/driver-check?vidpid=…&make=…` | Driver availability + quirks lookup |
| `POST`   | `/wizard/apply-quirks` | Reconcile SANE config against connected USB devices |
| `GET`    | `/setup` | Shared printers + scanners with per-OS download URLs (public if `PORTAL_PUBLIC_SETUP=true`); `?via=tailscale` builds them for the Tailscale name (`409` if none) |
| `GET`    | `/setup/printers/:queue/install.sh` | macOS/Linux installer |
| `GET`    | `/setup/printers/:queue/install.ps1` | Windows 10/11 PowerShell installer |
| `GET`    | `/setup/printers/:queue/install.bat` | Windows `.bat` wrapper (ExecutionPolicy Bypass) |
| `GET`    | `/setup/printers/:queue/airprint.mobileconfig` | Unsigned iOS/iPadOS AirPrint profile (`?via=tailscale`, `?tls=0\|1`) |
| `GET`    | `/setup/printers/:queue/ppd` | The queue's PPD as served by CUPS |
| `GET`    | `/setup/printers/:queue/drivers/:os/:file` | Admin-supplied vendor driver file |
| `GET`    | `/satellites` | Satellite sites: state, announcements, shared-back printers, pending tokens |
| `POST`   | `/satellites/pairing-tokens` | One-time pairing token (15 min, shown once) |
| `DELETE` | `/satellites/:id` | Forget a satellite (revokes its secret) |
| `POST`   | `/satellites/:id/printers/:printerId/queue` | CUPS queue pointing at the satellite's relay for a shared-back printer |
| `POST`   | `/satellite/pair` | Satellite → main: exchange a pairing token for a per-satellite secret (tailnet sources only, not session-gated) |
| `POST`   | `/satellite/heartbeat` | Satellite → main: status report, returns what to announce (`Authorization: Bearer <id>.<secret>`) |
| `GET`    | `/logs/:service` | Tail service logs |
| `GET`    | `/services` | Service status |
| `POST`   | `/services/:name/restart` | Restart a service |
