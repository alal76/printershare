# PrinterShare User Guide — v1.3.0 Beta

This guide covers installation, first-run setup, daily use, and troubleshooting.

## Set host placeholder once

Define your server address once and reuse throughout this guide:

```bash
HOST_IP=192.168.1.10    # example — replace with your server's IP
```

Portal endpoints after installation:

| Endpoint | URL |
|---|---|
| Portal (login + scan + devices) | `http://${HOST_IP}/` |
| CUPS admin (proxied) | `http://${HOST_IP}/cups/` |
| scanservjs raw UI | `http://${HOST_IP}/scanner/` |
| API health check | `http://${HOST_IP}/api/v1/health` |

---

## 1. Installation

### 1.1 Native install (Debian 12 / Ubuntu 22.04 LXC) — recommended


```bash
curl -fsSL https://raw.githubusercontent.com/alal76/printershare/main/scripts/install.sh | sudo bash
```

The installer:
- Installs CUPS, sane-utils, scanservjs, pdfunite (poppler-utils), nginx, Node.js 24 LTS
- Clones the repo to `/opt/printershare`
- Prepares the environment and prints next steps
- **To complete install:**
   - For bare metal: `sudo bash scripts/install-native.sh`
   - For Proxmox LXC: `sudo bash scripts/proxmox/install.sh`
- Prints your credentials at the end — **write them down**

Services managed by systemd:
- `printershare-portal` — the Vue 3 portal (Express on port 3000)
- `cups` — CUPS print server
- `scanservjs` — scan backend on port 8080
- `nginx` — reverse proxy on port 80


---

## 2. Proxmox LXC USB passthrough

If the host is an LXC container, USB must be passed through from the Proxmox node.

### 2.1 On the Proxmox node

```bash
pct list                        # find your container ID
lsusb                           # confirm printer is visible on the node
pct stop <CTID>
pct set <CTID> -features nesting=1,keyctl=1
```

Edit `/etc/pve/lxc/<CTID>.conf` and add:

```ini
lxc.cgroup2.devices.allow: c 189:* rwm
lxc.mount.entry: /dev/bus/usb dev/bus/usb none bind,optional,create=dir
```

```bash
pct start <CTID>
pct exec <CTID> -- lsusb     # printer must appear here
```

If the printer is not visible: unplug and replug the USB cable, then re-run the last command.

---

## 3. First login and password change

1. Open `http://${HOST_IP}/` in your browser
2. Log in with:
   - **Username:** `admin`
   - **Password:** `changeme` (or the generated password from the installer summary)
3. If you log in with the default password `changeme`, you will be redirected to the
   **Change Password** page immediately — enter a new password (minimum 8 characters)
4. After changing the password, you land on the dashboard

> as `PORTAL_PASS`. After changing it via the portal, the file is updated automatically —
> no service restart required.
> The generated password from the installer is stored in `/etc/printershare/portal.env`
> as `PORTAL_PASS`. After changing it via the portal, the file is updated automatically —
> no service restart required.

---

## 4. Setup Wizard

The wizard launches automatically when PrinterShare has not been configured yet.

Step-by-step:

| Step | What it does |
|---|---|
| **Prerequisites** | Checks USB visibility and system dependencies |
| **USB Detection** | Reads `lsusb`, matches against the device quirks catalogue, suggests PPD and SANE backend |
| **Passwords** | Sets Samba share password |
| **Network** | Confirms the HTTPS port |
| **Security** (mandatory) | Strong admin password, auth stays on, allowed client networks (pre-filled from your LAN), and one opt-in switch per guest feature: printing, scanning, Samba guest, NFS export (read-only by default), public Drivers & setup page. All are off by default. A review screen shows exactly what will be written before you apply. Run it again any time: **Settings → Security → Run security setup** |
| **Cloud** | Optional: configure rclone remote for Google Drive or OneDrive |
| **Remote Access** | Optional: Tailscale auth key (or connect Tailscale later via browser login in Settings — see §8) |
| **Confirm** | Applies device quirks, creates CUPS queue, starts all services |

You can re-run the wizard at any time from the portal settings page, or reset it:

```bash
curl -X POST http://${HOST_IP}/api/v1/wizard/reset
```

---

## 5. Printing

### 5.0 Drivers & setup page (easiest)

Open `http://${HOST_IP}/setup` on the device you want to set up. It lists every shared
printer and scanner, opens on the tab for your OS, and offers a one-click installer
(Windows `.bat`/PowerShell, macOS/Linux `.sh`), the PPD, any vendor driver files the
admin added, and instructions for phones. To let guests use it without a portal
login, set `PORTAL_PUBLIC_SETUP=true`. Details: [docs/drivers-and-setup.md](docs/drivers-and-setup.md).

### 5.1 Windows 10/11 (IPP Everywhere — no driver required)

1. **Settings → Bluetooth & devices → Printers & scanners → Add device**
2. Windows auto-discovers the printer on the LAN
3. If not found, use the installer from the Drivers & setup page, or choose
   **The printer that I want isn't listed → Select a shared printer by name**, enter
   `http://${HOST_IP}:631/printers/<queue>`, and pick **Microsoft PS Class Driver**

### 5.2 macOS / iOS (AirPrint)

No setup needed — the printer appears in the Print dialog automatically via Bonjour/mDNS.

### 5.3 Android (Mopria)

1. Install [Mopria Print Service](https://play.google.com/store/apps/details?id=org.mopria.printplugin)
2. Open any app and tap **Print** — the printer is discovered automatically

### 5.4 Linux (CUPS client)

```bash
sudo lpadmin -p MyPrinter -E -v ipp://${HOST_IP}:631/printers/USB-Printer -m everywhere
lpoptions -d MyPrinter
echo "test" | lp
```

### 5.5 Setting a default printer

If you have more than one printer configured, open **Devices** in the portal and click the
star icon on the printer you want as default. Only the *first* printer you add claims the
default slot automatically — adding a second or third printer never silently changes it.

### 5.6 Adding an older network printer (no driverless/IPP Everywhere support)

Most modern network printers support driverless printing and just need their IPP address
(§5.1–5.4). For an older printer that only exposes raw JetDirect (port 9100) or LPD:

1. Open **Devices → Add Network Printer**
2. Enter a name and the address as `socket://<printer-ip>:9100` or `lpd://<printer-ip>/queue`
3. Under **Driver**, search for the printer's make/model (searches the ~14,000 PPDs already
   installed via foomatic-db/gutenprint/hplip) and pick a match
4. If nothing matches and you have a `.ppd` file from the manufacturer's site, add the
   printer first (it gets a generic PostScript driver as a placeholder), then open its
   **Settings → Change Driver** and upload the `.ppd` there

---

## 6. Scanning

Open `http://${HOST_IP}/` and navigate to **Scan**.

### 6.1 Single page scan

1. Select **Format** (PDF High, JPEG High, PNG, etc.)
2. Select **Resolution** (300 dpi is a good default)
3. Select **Color mode** (Color, Grayscale, or Line Art)
4. Click **Scan** — the file appears in the file list when ready
5. Click the file name to download

### 6.2 Multi-page PDF (flatbed)

1. Select a PDF format
2. Check **Multi-page document**
3. Place the first page on the glass and click **Scan page 1**
4. When the scan finishes, replace with the next page and click **Scan page 2**
5. Repeat until all pages are scanned
6. Click **Finish PDF (N pages)** — the pages are merged into a single PDF

### 6.3 ADF auto-feed

1. Load all pages in the ADF tray
2. Select **Source: ADF**
3. Check **Multi-page document**
4. Click **Scan** — scanservjs feeds all pages automatically
5. One multi-page PDF is produced

### 6.4 Advanced image filters

Expand the **Advanced** section to enable optional filters applied during scan:

- **Auto-contrast** — normalises contrast range
- **Auto-levels** — normalises histogram per channel
- **Threshold** — converts to pure black/white (useful for text documents)
- **Blur** — light smoothing
- **More-contrast** — additional contrast boost

### 6.5 OCR formats

Selecting **OCR → PDF** or **OCR → text** runs Tesseract OCR on the scanned image
and embeds a searchable text layer (requires Tesseract to be installed on the host).

### 6.6 Setting a default scanner

If more than one scanner is visible (e.g. a USB scanner plus its own eSCL network
loopback, or several devices), open **Devices** and click the star icon on the one you
want the Scan page to use by default. Without this, the portal just uses whichever
device SANE happens to enumerate first — not necessarily a stable choice.

### 6.7 Adding a network scanner on a different subnet/VLAN

Scanners on the same network segment as the host are found automatically (no setup
needed). For a scanner on a different subnet or VLAN — where mDNS auto-discovery can't
reach it — register it manually:

1. Open **Devices → Network Scanners → Add**
2. Enter a name, its eSCL or WSD URL (e.g. `http://192.168.1.102:9095/eSCL`), and protocol
3. It will then appear in the Scanners list like any auto-discovered device

### 6.8 Scanning from other devices on the network

The attached scanner is exposed to other devices via eSCL/AirScan automatically — see the
[client setup guide](docs/clients.md#scanning) for per-OS
details. In short: macOS, iOS, and Linux discover it with no configuration; Windows needs
the free **Windows Scan** Store app (no native WSD support in this stack).

---

## 7. Scan file access

Scanned files are saved to the scans directory on the host (`/scans`).
They can be accessed from any device on the network:

| Protocol | Address |
|---|---|
| Portal download | `http://${HOST_IP}/` → Scan → file list |
| Samba (Windows/macOS) | `\\${HOST_IP}\scans` or `smb://${HOST_IP}/scans` (user `scanner` + `SAMBA_PASS`, unless Samba guest is on) |
| NFS (Linux/macOS) | Docker: `${HOST_IP}:/` (NFSv4) or `${HOST_IP}:/exports/scans` (NFSv3); native: `${HOST_IP}:<SCANS_PATH>`. Only if NFS was enabled in the Security step; read-only by default |

With **guest printing** off (the default), clients print with the print user
(`printer` + the password shown once by the Security step). iPhone/iPad and Mac ask
for it once. Many Android phones and the built-in Windows IPP driver cannot log in;
if you use those, turn guest printing on. See
[SECURITY.md](SECURITY.md#authenticated-printing-and-driverless-clients).

---

## 8. Daily operations

### Native/LXC install (systemd)

```bash
systemctl status printershare-portal
systemctl restart printershare-portal
journalctl -u printershare-portal -f
journalctl -u cups -f
journalctl -u scanservjs -f
journalctl -u nginx -f
```


### Settings

Use the portal **Settings** view to change:
- Portal admin password
- Cloud backup remotes
- Tailscale config
- Drivers & setup options (`PORTAL_PUBLIC_SETUP`, `PRINTERSHARE_HOST`)

Or edit the env file directly:
- Native/LXC: `/etc/printershare/portal.env`

After changing the env file in native mode, restart the portal:
```bash
systemctl restart printershare-portal
```

### Connecting Tailscale via browser login

The easiest way to enable Tailscale doesn't need an auth key at all:

1. Open **Settings → Tailscale → Connect via Browser**
2. Click the link that appears and finish signing in — on your phone, laptop, or any
   device, it doesn't have to be the PrinterShare host itself
3. The Settings page updates automatically once you're connected

The **Tailscale Auth Key** field further down (under "Remote Access (Advanced)") is still
available for unattended/scripted provisioning, but isn't needed for normal setup.

### Logs

The portal logs to the journal — everything goes through `journalctl`, nothing to
configure:

```bash
journalctl -u printershare-portal -f                # everything, live
journalctl -u printershare-portal -f -g audit         # who changed what (logins, printer/scanner
                                                       # changes, settings updates) — no secrets logged
journalctl -u printershare-portal --since "1 hour ago"
```

Set **Log Level** in Settings → Storage & Retention (`debug`/`info`/`warn`/`error`) if
you need more or less detail; it takes effect on the next restart. Journal disk usage is
capped at 200MB / 2 weeks by default so it can't fill up the host over time.

### Scan file retention

Scan files are deleted automatically after 14 days by default. To change that:

1. Open **Settings → Storage & Retention**
2. Set **Scan Retention (days)** — `0` keeps everything forever
3. Save

The purge itself runs once a day (`printershare-scan-purge.timer`). To check what it's
done:

```bash
journalctl -t printershare-scan-purge -n 20
```

If you rely on the cloud-backup rclone upload rather than local retention, make sure the
retention window is generous enough that files aren't deleted before they've had a chance
to upload.

### Disk space

The Dashboard's **Scan Files** tile shows a warning once the scans partition passes 80%
used, and turns red past 90% — a heads-up before the disk actually fills, which would
otherwise fail scans and backups silently.

---

## 9. Update / redeploy

```bash
./scripts/deploy.sh
```

This runs on the server:
```bash
cd /opt/printershare
git pull --ff-only
cd portal && npm run build
rm -rf public && cp -r dist public
systemctl restart printershare-portal
```

---

## 10. Backup & restore

A weekly backup runs automatically (`printershare-backup.timer`) to
`/var/backups/printershare`, pruned after 30 days. It includes:
- Portal env file (`/etc/printershare/portal.env`)
- CUPS configuration (`/etc/cups`)
- Samba configuration (`/etc/samba/smb.conf`)
- Network scanner configuration (`/etc/sane.d/airscan.conf`)
- Portal state (default printer/scanner preference, wizard state)
- Scan files

To run one manually:
```bash
./scripts/backup.sh                  # → backups/YYYY-MM-DD_HH-MM-SS.tar.gz
./scripts/backup.sh --dest /mnt/nas
./scripts/backup.sh --exclude-scans  # config/state only
```

Check what the scheduled backup has been doing:
```bash
journalctl -t printershare-backup -n 20
ls -la /var/backups/printershare/
```

### Restoring

```bash
sudo bash scripts/restore.sh /var/backups/printershare/2026-08-24_03-00-00.tar.gz
```

It prints what it's about to overwrite and asks for confirmation first — nothing happens
until you confirm (or pass `--yes` for scripted use). It restarts CUPS, Samba, and the
portal afterward so the restored config takes effect immediately.

**Test this before you need it.** A backup nobody has ever restored from isn't a backup
you can rely on — run `restore.sh` against a recent archive at least once so you know the
procedure works before an actual failure.

---

## 11. Troubleshooting

### Self-check and automatic repair (printershare-doctor)

Native/LXC installs run `printershare-doctor.timer` every 2 minutes. It checks
the whole print/scan chain, fixes what is safe to fix, and reports the rest:

| Check | Detects | Automatic action |
|---|---|---|
| `printer_usb` | Printer switched off or disconnected (jobs waiting or not) | Reported (top bar shows **Printer off / disconnected**) |
| `scanner_usb` | Scanner switched off or disconnected | Reported (top bar shows **Scanner unavailable**) |
| `services` | cups / scanservjs / airsane / portal / nginx not running | Restart (never while a scan is running) |
| `cups_queues` | Queue disabled by a backend error; job stuck > 15 min with the printer on | `cupsenable`/`cupsaccept`; restart CUPS |
| `sane_config` | XML scanner config (e.g. Samsung `smfp.conf`) made unparsable | Trim the junk, keep `*.pre-doctor` backup |
| `scanner_detect` | Scanner attached but not listed by SANE | Re-apply device quirks, re-check |
| `scanner_busy` | Scanner stuck "Device busy" with no scan running | USB reset (max every 30 min); else asks you to power-cycle |
| `pdf_pipeline` | ImageMagick policy blocking scan-to-PDF | Relax the two blocking rules |
| `portal_download` | Scans (names with spaces) can't be downloaded | Restart portal once, else report |
| `disk` | Scans filesystem ≥ 85 % / 95 % | Reported |

```bash
printershare-doctor.sh --dry-run --json      # run now, change nothing
cat /var/lib/printershare/doctor.json        # last result (also in GET /api/v1/health → "doctor")
journalctl -t printershare-doctor -n 50      # problems found and fixes applied
```

Optional alerts: put `PRINTERSHARE_ALERT_WEBHOOK=https://…` in
`/etc/printershare/doctor.env` — the status JSON is POSTed whenever the state
changes or a fix is applied (works with a Home Assistant webhook, ntfy, etc.).

### USB device not detected after boot

```bash
lsusb | grep -i samsung   # verify USB is visible
systemctl restart cups
scanimage -L              # confirm SANE can see the scanner
```

If still missing: unplug and replug the cable, wait 5 seconds, retry.

### A newly plugged-in printer/scanner has no driver

The hotplug timer checks for USB changes every 20s and installs any matching driver
package automatically — no re-run of the installer needed. Check it's running and see
what it did:

```bash
systemctl status printershare-hotplug.timer
journalctl -t printershare-hotplug -n 30
```

If the device isn't in the quirks catalogue at all, use the **Devices** page: for
printers, search the driver catalogue or upload a vendor `.ppd` (see §5.6); for network
scanners on a different subnet, register it manually (see §6.7). There's no equivalent
manual-driver option for USB scanners — SANE backends are native code, not something
safe to accept as an upload; if apt has no matching package, the device isn't supported.

### Cannot log in to the portal

Check the portal service is running:
```bash
systemctl is-active printershare-portal
curl -s http://127.0.0.1:3000/api/v1/health | python3 -m json.tool
```


If the password is unknown, reset it by editing `/etc/printershare/portal.env`:
```ini
PORTAL_PASS=changeme
```
Then restart: `systemctl restart printershare-portal`
Log in with `changeme` — you will be prompted to set a new password.

### CUPS unavailable at /cups/

```bash
systemctl status cups
curl -s http://127.0.0.1:631/
```

### Scan fails or scanner not found

```bash
systemctl status scanservjs
curl -s http://127.0.0.1:8080/api/v1/context | python3 -m json.tool
scanimage -L
```

If the SANE backend is wrong for your device:
```bash
curl http://${HOST_IP}/api/v1/wizard/quirks?vidpid=04e8:344f | python3 -m json.tool
curl -X POST http://${HOST_IP}/api/v1/wizard/apply-quirks | python3 -m json.tool
```

### Print jobs stuck in queue

1. Open `http://${HOST_IP}/cups/` and clear blocked jobs
2. Power-cycle the printer
3. Run a test page from the portal **Devices** view

### Disk filling up

The Dashboard's Scan Files tile warns at 80% used and turns red past 90%. Check:

```bash
df -h /srv/printershare/scans
journalctl -t printershare-scan-purge -n 20   # is the daily purge actually running?
```

If scans are accumulating faster than expected, lower **Scan Retention (days)** in
Settings → Storage & Retention, or purge manually right now:

```bash
sudo systemctl start printershare-scan-purge.service
```

### Device-specific quirks

PrinterShare maintains a JSON catalogue of known per-device fixes at
`portal/server/data/device-quirks.json`. If your device is misbehaving, check what
the catalogue knows:

```bash
curl "http://${HOST_IP}/api/v1/wizard/quirks?vidpid=$(lsusb | grep -i <brand> | awk '{print tolower($6)}')" | python3 -m json.tool
```

To re-apply fixes without rebooting:
```bash
curl -X POST http://${HOST_IP}/api/v1/wizard/apply-quirks
```

---

## 12. Security checklist

Before sharing the portal on a wider network:

- [ ] Complete the wizard's Security step (strong admin password, auth on, allowed networks)
- [ ] Check **Settings → Security** shows "Default-deny" and only the guest features you want
- [ ] Set a strong `PORTAL_SECRET` (`openssl rand -hex 32`; the Security step does this if it is weak)
- [ ] Keep the host OS and packages up to date (`apt-get upgrade`)
- [ ] For remote access use Tailscale; don't expose the portal to the internet (if you must, use HTTPS + strong auth)
- [ ] Leave `PORTAL_PUBLIC_SETUP=false` unless the LAN is trusted

See [SECURITY.md](SECURITY.md) for detailed hardening instructions.
