<!-- Beta test version v1.3.0 -->
# Client setup

**Shortcut:** open `http://<server-ip>/setup` (**Drivers & setup**) on the
device you want to set up. It lists every shared printer and scanner, opens
on the tab for your OS, and offers one-click installers. See
[drivers-and-setup.md](drivers-and-setup.md). The manual steps are below.
The portal's **Remote use & setup** page (`/help`) has the same guide in plain
language, printable, with a QR code for phones.

Away from home, use Tailscale. It does **not** carry Bonjour/mDNS, so devices
won't discover the printers there: add them by address (or with the iPhone/iPad
profile) as described in [remote-access.md](remote-access.md).

## Compatibility

| System | Printing | Scanning | Away (Tailscale) |
|---|---|---|---|
| Windows 11, Windows 10 (recent) | Installer; inbox Microsoft IPP Class Driver | Windows Scan app, or web scanner | Tailscale installer |
| Windows 10 (older builds without the IPP class driver) | Installer falls back to the inbox Microsoft PS Class Driver | Windows Scan app, or web scanner | Tailscale installer |
| Windows on ARM | Installer; inbox class drivers (vendor x64 drivers not needed) | Windows Scan app, or web scanner | Tailscale installer |
| macOS | AirPrint, automatic | Image Capture / Preview | Installer or add by IP |
| iOS / iPadOS | AirPrint, automatic | Web scanner, eSCL apps | AirPrint profile |
| Android 8+ (incl. Samsung, Amazon Fire) | Default Print Service or Mopria | Mopria Scan, or web scanner | Add by IP address |
| ChromeOS | Built-in IPP, automatic or *Add manually* | Scan app (same network only), or web scanner | Add manually; scan via web |
| Linux (Debian, Ubuntu, Fedora, Arch, …) | CUPS, IPP Everywhere (driverless) | `sane-airscan` | Tailscale installer |
| FreeBSD | CUPS (`pkg install cups`) + installer / `lpadmin` | `sane-airscan`, or web scanner | Tailscale installer |

The web scanner (`http://<server-ip>/scanner/`) works in any browser on every system.

Replace `<queue>` with the CUPS queue name shown on the portal's Devices or Drivers & setup page.

## Printing

### macOS / iOS / iPadOS (AirPrint)
No setup needed: the printer appears in the Print dialog through Bonjour.

**iPhone / iPad on another network or over Tailscale:** open Drivers & setup in
Safari, pick *iPhone / iPad* and tap **Install AirPrint profile**, then
*Settings → Profile Downloaded → Install*. iOS labels the profile
"Unverified" because it is not signed; it only adds the printer. iPads that
report a Mac user agent ("Request Desktop Website") are still recognised and
get the iPhone / iPad tab.

If the Mac is on another subnet or VLAN, add it by address:

```bash
sudo lpadmin -p <queue> -E -v ipp://<server-ip>:631/printers/<queue> -m everywhere
```

### Windows 11 / 10 / Windows on ARM
1. **Settings → Bluetooth & devices → Printers & scanners → Add device.** The
   printer is usually discovered over IPP.
2. If it isn't: download the installer from the Drivers & setup page, or
   click *The printer that I want isn't listed → Select a shared printer by name*,
   enter `http://<server-ip>:631/printers/<queue>` and pick
   **Microsoft PS Class Driver** (generic PostScript; PrinterShare converts
   for the printer). Use the IP address if a `.local` name fails with `0x00002ef3`.
3. Older Windows 10 builds that lack the Microsoft IPP Class Driver, and
   Windows on ARM (where vendor x64 drivers don't install), use the PS Class
   Driver path; the installer picks it automatically.

Scans share: `\\<server-ip>\Scans`

### Android (Default Print Service / Mopria)
Android 8+ includes the **Default Print Service**, which discovers the printer
on the same Wi-Fi: choose *Print* (or *Share → Print*) in any app.

If it doesn't appear (or over Tailscale): *Settings → Connected devices →
Connection preferences → Printing → Default Print Service → ⋮ → Add printer →
Add printer by IP address*, and enter the server address (or its Tailscale
name). Apps that ask for a full address take
`ipp://<server-ip>:631/printers/<queue>`.

Alternatively install
[Mopria Print Service](https://play.google.com/store/apps/details?id=org.mopria.printplugin)
and turn it on (it also has a manual add).

- **Samsung** phones/tablets: *Settings → Connections → More connection settings → Printing*.
- **Amazon Fire** tablets: *Settings → Connected Devices → Printing* (built-in print service; Mopria from the Amazon Appstore if needed).
- Many Android print services can't send a password. If printing fails with an
  authentication error, enable guest printing for your network (`GUEST_PRINTING=true`,
  see [SECURITY.md](../SECURITY.md#authenticated-printing-and-driverless-clients)).

### ChromeOS
Printers on the same network usually appear by themselves in the print
dialog (Ctrl+P). To add one by address (other network or Tailscale):
*Settings → Print and scan → Printers → Add printer → Add manually*:

- Address: `<server-ip>:631` (or the Tailscale name)
- Protocol: **IPP**
- Queue: `printers/<queue>`
- Manufacturer: leave on generic / IPP Everywhere if asked.

### Linux / FreeBSD
FreeBSD: `pkg install cups` and start `cupsd` first; the commands are the same.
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
- **Android**: install **Mopria Scan** from Google Play (finds eSCL scanners on the same Wi-Fi), or use the web scanner.
- **ChromeOS**: the built-in **Scan** app finds eSCL scanners on the same
  network only; otherwise use the web scanner.
- **Over Tailscale (all systems)**: scanner discovery needs mDNS, so use the web scanner.

On every platform, the portal's own scan page (`http://<server-ip>/`) and the
scanservjs UI (`http://<server-ip>/scanner/`) work in any browser with no setup.
That is the primary interface; the OS integrations above are a convenience layer on top.

## Helper scripts

[`clients/`](../clients/) has interactive helpers (`client-linux.sh`,
`client-macos.sh`, `client-windows.bat`) that add printers, mount shares and
attach USB/IP devices. For printers they use the Drivers & setup installers
when the portal allows it.
