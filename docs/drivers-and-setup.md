<!-- Beta test version v1.3.0 -->
# Drivers & setup page

The portal's **Drivers & setup** page (`http://<server-ip>/setup`) lists every
shared printer and scanner and gives each operating system the right way to
add them, so nobody has to work out the printer model or hunt for a driver.
It opens on the tab for the visitor's OS (detected from the browser's user
agent; iPads in desktop mode are recognised by their touch support, Chromebooks
by `CrOS`), and the tabs let the visitor switch manually.

| OS | What the page offers |
|---|---|
| **Windows 11/10, Windows on ARM** | `.bat` + `.ps1` installer per printer, a PowerShell one-liner, and manual steps |
| **macOS** | AirPrint note (usually nothing to do), `.sh` installer, PPD download, `lpadmin` one-liner |
| **Linux / BSD** | `.sh` installer, PPD download, `lpadmin` one-liner |
| **iOS / iPadOS** | AirPrint instructions plus a downloadable AirPrint profile (`.mobileconfig`) |
| **Android** | Default Print Service discovery, manual add by address, Mopria, Samsung / Fire notes |
| **ChromeOS** | *Add printer → Add manually* values (address, IPP, queue); Scan app note |
| **Scanners** | Per-OS eSCL/AirScan instructions, plus the web scanner (`/scanner/`) as a fallback that works everywhere |

Optional vendor driver files and vendor download links are listed under each printer.
A QR code at the bottom opens the page on a phone, and a link leads to the
plain-language **Remote use & setup** guide (`/help`).

## Local network or Tailscale

*Where is this device?* switches between **Same network** and **Away, over
Tailscale**. With Tailscale the page reloads from `GET /api/v1/setup?via=tailscale`
and every installer, profile and address uses the server's Tailscale name
(`PRINTERSHARE_TAILSCALE_HOST`, else the MagicDNS name from `tailscale status --json`,
else the Tailscale IP). The download links carry `?via=tailscale` so the
generated scripts embed that name too. The page also explains that Bonjour/mDNS
does not work over Tailscale, so printers must be added by address. See
[remote-access.md](remote-access.md).

## How the installers work

All URLs are built from `PRINTERSHARE_HOST` if it is set. Otherwise they use
the host name the visitor used to reach the portal (the `Host` header). That
value is validated: only a plain host name, IPv4 or `[IPv6]` address with an
optional port is accepted. The printer URI is
`ipp://<host>:631/printers/<queue>` (the port comes from `CUPS_PUBLIC_PORT`).

### macOS and Linux: `install.sh`

```bash
sh printershare-<queue>.sh [auto|everywhere|generic|ppd]
```

- **auto** (default): `lpadmin -p <queue> -E -v ipp://… -m everywhere`
  (driverless IPP Everywhere). If that fails, it falls back to a generic
  PostScript/PDF PPD. Either way the client sends PDF or PostScript, and
  PrinterShare's CUPS queue converts it for the printer with the driver
  installed on the server.
- **ppd**: downloads the queue's own PPD from
  `http://<host>:631/printers/<queue>.ppd` and installs it. Only use this
  when the client has the same vendor filters installed, because that PPD
  points at filter programs that live on the server.

It uses `sudo` when it isn't run as root, so `curl … | sh` works.

### Windows 10/11: `install.ps1` + `install.bat`

Put both files in the same folder and double-click the `.bat`. It runs the
PowerShell script with `-ExecutionPolicy Bypass` for that one run only; if
the `.ps1` is missing, it downloads it from the portal first. The script asks
for administrator rights, because adding a local printer needs them.

With `-Driver Auto` (the default) it tries these in order:

1. **`Add-Printer -IppURL http://<host>:631/printers/<queue>`**: directed
   IPP discovery on Windows 11 22H2 and later. Windows picks the inbox
   **Microsoft IPP Class Driver** itself. This is the only path that still
   works with *Windows protected print mode* turned on. The new printer is
   renamed to the queue name.
2. **`Add-Printer -Name <queue> -DriverName "Microsoft IPP Class Driver" -PortName http://…`**:
   an Internet-printing (http) port with the IPP class driver. The driver is
   added with `Add-PrinterDriver` if it is in the driver store, but it is
   often missing from the Add Printer list. The script enables the
   *Internet Printing Client* Windows feature if it is off.
3. **`Add-PrinterDriver -Name "Microsoft PS Class Driver"`, then `Add-Printer … -PortName http://…`**:
   the generic PostScript class driver. Windows sends PostScript and CUPS
   converts it for the printer. This is the long-standing known-good
   combination for CUPS queues: for example, Windows 11 printing to a
   Samsung SCX-3400 queue at `http://<server-ip>:631/printers/<queue>`.

To skip straight to one path, use `-Driver IPP` (steps 1–2) or `-Driver PostScript` (step 3).
If pages come out blank or garbled with the IPP class driver, re-run with `-Driver PostScript`.

If nothing works, the script prints the manual route: *Settings → Bluetooth &
devices → Printers & scanners → Add device → "The printer that I want isn't
listed" → "Select a shared printer by name"* → `http://<server-ip>:631/printers/<queue>`,
then choose **Microsoft PS Class Driver**. If a `.local` name fails with error
`0x00002ef3`, use the server's IP address instead; opening the portal by IP
makes the page generate IP-based URLs.

### Phones, tablets and Chromebooks

iOS/iPadOS (AirPrint), Android 8+ (Default Print Service / Mopria) and
ChromeOS find PrinterShare's printers automatically over Bonjour on the same
network. No download needed.

When discovery can't work (another network, a guest VLAN, Tailscale), iPhones
and iPads can install the **AirPrint profile**:
`/api/v1/setup/printers/<queue>/airprint.mobileconfig[?via=tailscale]`. It is
an unsigned configuration profile (iOS shows "Unverified") with one
`com.apple.airprint` payload: host, port 631, `printers/<queue>`, and
`ForceTLS` on unless guest printing is enabled (`?tls=0|1` overrides). All
values are validated and XML-escaped, and its identifiers are derived from the
host and queue so re-installing replaces the old copy. Android and ChromeOS add
the printer by address instead (the page shows the values).

## Vendor driver files (`DRIVERS_DIR`)

Admins can publish official vendor drivers for a queue by copying them into:

```
$DRIVERS_DIR/<cups-queue>/<windows|macos|linux|ios|android>/<file>
```

The native default is `/var/lib/printershare/drivers`. In Docker, the host
directory `DRIVERS_HOST_PATH` (default `/srv/printershare/drivers`) is mounted
read-only at `/drivers`. Files appear on the page under the matching OS tab
and are served as `application/octet-stream` downloads. Path components are
validated, `..` and absolute paths are rejected, and symlinks are resolved and
must stay inside `DRIVERS_DIR`.

The quirks catalogue can also list official vendor download pages
(`vendor_drivers`). These are shown as links, and only `https://` links are passed through.

**Vendor driver binaries are never committed to this repository.** Most vendor
drivers forbid redistribution in their licences, they change often, and a
public repo full of binaries nobody can audit would be a supply-chain risk.
Each admin downloads them from the vendor and drops them into their own
`DRIVERS_DIR`. Driverless printing (IPP Everywhere / AirPrint / Mopria, plus
the inbox Windows class drivers) covers almost every client without them.

## Access control

By default the page and its `/api/v1/setup/*` endpoints need a portal login,
like everything else. Set **`PORTAL_PUBLIC_SETUP=true`** to let LAN guests use
the page without an account. That opens only read-only `GET`s to
`/api/v1/setup` and `/api/v1/setup/...`. Guests see the names of the shared
printers and scanners and the server address, nothing else; every other API
stays behind the login. The `curl … | sh` and PowerShell one-liners are only
shown when this is on, because they can't carry a session cookie. See
[SECURITY.md](../SECURITY.md#7-drivers--setup-downloads).

## API

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/v1/setup[?via=tailscale]` | Printers (with per-OS URLs, vendor links, local driver files), scanners, and Tailscale availability; `409` for `via=tailscale` when no Tailscale name is known |
| `GET` | `/api/v1/setup/printers/:queue/install.sh` | macOS/Linux installer |
| `GET` | `/api/v1/setup/printers/:queue/install.ps1` | Windows PowerShell installer |
| `GET` | `/api/v1/setup/printers/:queue/install.bat` | Windows `.bat` wrapper |
| `GET` | `/api/v1/setup/printers/:queue/airprint.mobileconfig` | iPhone/iPad AirPrint profile (`?via=tailscale`, `?tls=0\|1`) |
| `GET` | `/api/v1/setup/printers/:queue/ppd` | The queue's PPD (404 for driverless queues) |
| `GET` | `/api/v1/setup/printers/:queue/drivers/:os/:file` | A file from `DRIVERS_DIR` |
