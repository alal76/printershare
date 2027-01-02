<!-- Beta test version v1.3.0 -->
# Architecture

```
USB Printer/Scanner
      │ USB
      ▼
┌───────────── LXC / Linux Host ──────────────────┐
│                                                 │
│  ┌──────────┐  ┌─────────────┐  ┌───────────┐  │
│  │  CUPS    │  │ scanservjs  │  │  Portal   │  │
│  │  :631    │  │  :8080      │  │  :3000    │  │
│  └────┬─────┘  └──────┬──────┘  └─────┬─────┘  │
│       │               │               │        │
│  ┌────▼───────────────▼───────────────▼─────┐  │
│  │          nginx reverse proxy  :80/443     │  │
│  │  /        → portal:3000                  │  │
│  │  /cups/   → cups:631                     │  │
│  │  /scanner/   → scanservjs:8080              │  │
│  └───────────────────────────────────────────┘  │
│                                                 │
│  ┌──────────┐  ┌──────────────┐                 │
│  │  Samba   │  │  NFS :2049   │  (optional)     │
│  │  :445    │  └──────────────┘                 │
└──┴──────────┴────────────────────────────────────┘
```

The portal is a **Vue 3 + TypeScript SPA** backed by an **Express 5** API server.
In the native or Proxmox LXC install, the portal process is managed by `systemd` (`printershare-portal.service`).

## How printing and scanning reach clients

- **Printing** — CUPS owns the USB (or network) printer and re-shares every
  queue over IPP on port 631, announced via Bonjour/mDNS. iOS/macOS see it as
  AirPrint, Android as Mopria, Windows/Linux as IPP Everywhere. CUPS converts
  the PDF/PostScript/raster a client sends into the printer's own language
  using the driver bound to the queue, so clients never need the vendor driver.
- **Scanning** — SANE drives the scanner locally. AirSane re-announces it as an
  eSCL/AirScan scanner; scanservjs and the portal provide the web scanning UI.

## Components

| Component | Role |
|---|---|
| **CUPS** | USB printer sharing — IPP + Bonjour auto-discovery |
| **scanservjs** | Scan backend + preview UI (`/scanner/`) |
| **Portal** | Vue 3 SPA + Express API — main user interface |
| **nginx** | Reverse proxy, single port 80/443 entry point |
| **Samba** | SMB/CIFS share for scan files |
| **NFS** | Unix/macOS network file share |
| **rclone** | Post-scan cloud upload (Google Drive / OneDrive) |
| **Tailscale** | Optional VPN for remote access |
| **AirSane** | Announces the SANE scanner over eSCL/AirScan (native install) |
| **ipp-usb** | IPP-over-USB bridge for driverless USB printers/scanners |


## Portal code layout

```
portal/
├── server/                  Express API (CommonJS)
│   ├── app.js               Bare app (used by tests)
│   ├── index.js             Entry point (app.listen)
│   ├── data/
│   │   └── device-quirks.json
│   ├── lib/                 auth, env, quirks lookup, setup-script generation, …
│   └── routes/              One file per API resource
└── src/                     Vue 3 + TypeScript SPA
    ├── components/
    ├── composables/
    ├── router/
    ├── stores/
    └── views/
```
