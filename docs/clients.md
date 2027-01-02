<!-- Beta test version v1.3.0 -->
# Client setup

**Shortcut:** open `http://<server-ip>/setup` (**Drivers & setup**) on the
device you want to set up. It lists every shared printer and scanner, opens
on the tab for your OS, and offers one-click installers. See
[drivers-and-setup.md](drivers-and-setup.md). The manual steps are below.

Replace `<queue>` with the CUPS queue name shown on the portal's Devices or Drivers & setup page.

## Printing

### macOS / iOS / iPadOS (AirPrint)
No setup needed: the printer appears in the Print dialog through Bonjour.
If the Mac is on another subnet or VLAN, add it by address:

```bash
sudo lpadmin -p <queue> -E -v ipp://<server-ip>:631/printers/<queue> -m everywhere
```

### Windows 10/11
1. **Settings → Bluetooth & devices → Printers & scanners → Add device.** The
   printer is usually discovered over IPP.
2. If it isn't: download the installer from the Drivers & setup page, or
   click *The printer that I want isn't listed → Select a shared printer by name*,
   enter `http://<server-ip>:631/printers/<queue>` and pick
   **Microsoft PS Class Driver** (generic PostScript; PrinterShare converts
   for the printer). Use the IP address if a `.local` name fails with `0x00002ef3`.

Scans share: `\\<server-ip>\Scans`

### Android (Mopria)
Android 8+ includes the Default Print Service; if the printer doesn't appear,
install [Mopria Print Service](https://play.google.com/store/apps/details?id=org.mopria.printplugin)
and turn it on. Every app's Print menu then finds the printer.

### Linux
```bash
sudo lpadmin -p <queue> -E -v ipp://<server-ip>:631/printers/<queue> -m everywhere
lpoptions -d <queue>
```

NFS share (only if NFS is enabled in the Security step; read-only by default).
`clients/client-linux.sh nfs` and `client-macos.sh nfs` try the native path first,
then the Docker path; set `NFS_PATH` to override.
```bash
# Native install (NFSv3 or v4): the real scans path (SCANS_PATH)
sudo mount -t nfs <server-ip>:/srv/printershare/scans /mnt/scans
# Docker install: the export is the NFSv4 root
sudo mount -t nfs -o vers=4 <server-ip>:/ /mnt/scans              # NFSv4 (TCP 2049 only)
sudo mount -t nfs -o vers=3 <server-ip>:/exports/scans /mnt/scans  # NFSv3 (needs 111 + 20048)
```

## Scanning

The scanner is shared over eSCL/AirScan (by AirSane), announced through mDNS:

- **macOS / iOS**: Image Capture, Preview (*File → Import from Scanner*) or the
  Notes/Files apps' scan import find it automatically.
- **Linux**: install `sane-airscan`; any SANE client (`scanimage -L`, Document
  Scanner, Simple Scan, XSane) then sees it as a normal device.
- **Windows 10/11**: Windows 11 can add eSCL scanners under *Printers & scanners →
  Add device*. If it doesn't appear (Explorer/WIA discovery relies on WSD, which
  this stack doesn't implement), install the free **Windows Scan** app from the
  Microsoft Store, which speaks eSCL directly.
- **Android**: use the web scanner, or an eSCL-capable scanning app.

On every platform, the portal's own scan page (`http://<server-ip>/`) and the
scanservjs UI (`http://<server-ip>/scan/`) work in any browser with no setup.
That is the primary interface; the OS integrations above are a convenience layer on top.

## Helper scripts

[`clients/`](../clients/) has interactive helpers (`client-linux.sh`,
`client-macos.sh`, `client-windows.bat`) that add printers, mount shares and
attach USB/IP devices. For printers they use the Drivers & setup installers
when the portal allows it.
