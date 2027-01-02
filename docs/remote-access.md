<!-- Beta test version v1.3.0 -->
# Remote access

**Recommendation: use Tailscale.** It gives your own phones and laptops access
to the portal, the printers (IPP) and the scans from anywhere, over an
encrypted WireGuard mesh, with no open ports on your router.

## Native / LXC install

*Settings → Tailscale → Connect via Browser* installs Tailscale if needed and
returns a login URL; no auth key is required. For unattended setups, paste a
reusable auth key under *Settings → Remote Access (Advanced)*.

## Docker

```bash
# .env
TAILSCALE_AUTH_KEY=tskey-auth-...
COMPOSE_PROFILES=remote
```

```bash
docker compose up -d
```

The container joins your tailnet as `printershare` with the tag
`tag:printershare`, which you can use in Tailscale ACLs to decide who may reach it.

## Printing and scanning over Tailscale

**Tailscale does not carry Bonjour/mDNS.** At home, phones, Macs and
Chromebooks find the printers by themselves; over Tailscale they don't. Nothing
is broken: add each printer **once, by address**, and it keeps working whenever
Tailscale is switched on.

1. Install Tailscale on the device and sign in to the same tailnet as the server.
2. Open **Drivers & setup** (`/setup`) and choose **Away, over Tailscale**.
   Every installer, profile and address on the page now uses the server's
   Tailscale name instead of its LAN address.
3. Follow the steps for your device:

| Device | Over Tailscale |
|---|---|
| Windows | Download and run the `.bat` installer again (it carries the Tailscale name) |
| macOS / Linux / FreeBSD | Run the `.sh` installer, or `lpadmin -p <queue> -E -v ipp://<tailscale-name>:631/printers/<queue> -m everywhere` |
| iPhone / iPad | Tap **Install AirPrint profile (Tailscale)**, then *Settings → Profile Downloaded → Install* (see below) |
| Android | *Default Print Service → Add printer → Add printer by IP address* with the Tailscale name, or Mopria's manual add |
| ChromeOS | *Settings → Print and scan → Printers → Add printer → Add manually*: address `<tailscale-name>:631`, protocol IPP, queue `printers/<queue>` |
| Scanning (all) | Use the web scanner (`http://<tailscale-name>/scanner/`). eSCL scanner apps need mDNS and won't find the scanner remotely |

The portal's **Remote use & setup** page (`/help`) has the same guide in plain
language, per OS, with a QR code that opens `/setup` on a phone. It prints cleanly.

For a whole second location (everyone there, no per-device setup), use a
**satellite** instead: a small box there re-announces the printers on its
LAN, so discovery works again. See [satellite.md](satellite.md).

### Which name is used

In this order:

1. `PRINTERSHARE_TAILSCALE_HOST`, if set (a host name or IP, no port; validated).
2. The server's MagicDNS name, auto-detected from `tailscale status --json`
   (`Self.DNSName`, e.g. `printershare.<tailnet>.ts.net`). Turn on MagicDNS in
   the Tailscale admin console so client devices can resolve it.
3. The server's Tailscale IPv4 address.

If Tailscale isn't connected and no name is configured, the choice is greyed
out on the setup page and `GET /api/v1/setup?via=tailscale` returns `409`.

### iPhone / iPad AirPrint profile

`GET /api/v1/setup/printers/<queue>/airprint.mobileconfig[?via=tailscale]`
returns a configuration profile with a single `com.apple.airprint` payload:
the host, port 631 and resource path `printers/<queue>`. iOS then lists the
printer in *Share → Print* even though it can't discover it. Install it from
Safari: tap *Allow*, then *Settings → Profile Downloaded → Install*.

The profile is **unsigned**, so iOS shows it as **Unverified**. That is
expected: it contains only the printer address (no certificates, VPN or
account settings) and can be removed at any time under *Settings → General →
VPN & Device Management*. Downloading it again replaces it rather than
adding a second copy.

`ForceTLS` is on unless guest printing is enabled (`GUEST_PRINTING=true`):
CUPS only accepts the print login over an encrypted connection. Append
`&tls=0` or `&tls=1` to override.

## Why there is no public tunnel

Earlier versions shipped an optional Cloudflare Tunnel profile. It was removed
in 1.3.0. A printer/scanner portal holds scanned documents and can start
print jobs and driver installs, so publishing it to the whole internet is the
wrong default for a home or small-office device. If you really need public
access, put it behind your own reverse proxy with TLS and strong
authentication, and read [SECURITY.md](../SECURITY.md) first.
