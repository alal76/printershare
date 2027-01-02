<!-- Beta test version v1.3.0 -->
# Device quirks catalogue

The canonical per-device fix table lives in
[`portal/server/data/device-quirks.json`](../portal/server/data/device-quirks.json).

Keys are lowercase `vid:pid` or `vid:*` vendor wildcards.
Lookup falls back: exact → vendor → make string → none.

```jsonc
{
  "04e8:344f": {
    "name":  "Samsung SCX-3400 Series",
    "make":  "samsung",
    "kind":  "mfp",
    "print": {
      "ppd":      "suld:Samsung_SCX-3400_Series.ppd.gz",
      "packages": ["suld-driver2-1.00.39"],
      "uri_hint": "usb://Samsung/SCX-3400%20Series"
    },
    "scan": {
      "sane_backend":   "smfp",
      "sane_blacklist": ["xerox_mfp"],
      "packages":       ["suld-driver2-1.00.39"]
    },
    "ipp_usb": false,
    "airsane": "ok",
    "notes":   "Requires Samsung ULD driver. ipp-usb does not work with this model."
  }
}
```

To add a new device: add an entry keyed by VID:PID from `lsusb`, commit, then reconcile
on the host:

```bash
curl -X POST http://<host-ip>/api/v1/wizard/apply-quirks
```

This reconciliation also runs automatically — `printershare-hotplug.timer` polls the
attached USB device set every 20s and re-applies the quirks catalogue (installing any
newly-required apt packages) whenever it changes, so plugging in a different printer or
scanner after install doesn't require re-running the installer or the wizard. It's a
polling timer rather than a udev rule because `systemd-udevd` cannot run inside an
unprivileged Proxmox LXC container (this project's primary deployment target) — `/sys`
isn't writable there, so udev rules never fire. Check its activity with:

```bash
systemctl status printershare-hotplug.timer
journalctl -t printershare-hotplug -f
```

### Driver detection beyond the quirks catalogue

For devices the quirks catalogue doesn't know about:
1. **Driver-less protocols** — AirPrint / IPP Everywhere (printers) and eSCL/AirScan
   (scanners) work with zero driver install, and are preferred whenever a device supports
   them.
2. **Local driver search** — `GET /api/v1/devices/drivers?q=…` searches the ~14,000 PPDs
   already installed via `foomatic-db` + `gutenprint` + `hplip`, for printers that need a
   real driver (older network printers, `socket://`/`lpd://` raw queues).
3. **PPD upload** — if a printer's driver isn't packaged for Debian, a user-downloaded
   vendor `.ppd` (plain text, not a binary) can be applied directly via
   `POST /api/v1/devices/printer/:name/ppd`.

### Vendor-only scanner drivers

Some scanner backends are not in the Debian/Ubuntu archive (Brother `brscan4`,
Epson `epsonscan2`). They are listed under `scan.vendor_packages`, never under
`scan.packages` (which must be apt-installable). `apply-device-quirks.sh`
prints a hint for them, and `scripts/vendor-drivers.sh` installs them from the
vendor's download only when the SHA-256 matches `scripts/vendor-drivers.json`
(nothing is vendored in this repository). See
[scanning.md](scanning.md#vendor-scanner-drivers).

There is deliberately **no** path that downloads and executes an arbitrary vendor
installer — that would mean running untrusted binaries as root, triggered by a USB event
or a driver search. SANE backends are compiled native code (not a text format like PPD),
so there is no equivalent "upload a scanner driver" feature for the same reason.

## Vendor driver links and tested devices

Catalogue entries may carry two optional fields used by the
[Drivers & setup page](drivers-and-setup.md) and the README device table:

```jsonc
"vendor_drivers": [{ "label": "HP support", "url": "https://support.hp.com/us-en/drivers" }],
"tested": { "connection": "USB", "print": true, "scan": true, "clients": "AirPrint, Mopria, …" }
```

Network printers that were tested but have no USB ID go in the top-level
`tested_network` array. After editing, regenerate the README table:

```bash
node scripts/gen-device-table.mjs
```
