# Satellite sites

A **satellite** brings PrinterShare to a second location (a relative's
house, a small office) without moving any hardware. It is a small, always-on
Linux box at that location, on the same tailnet as the main PrinterShare. A
Raspberry Pi Zero 2 W is enough.

- **Announces the main site's printers and scanner on its own LAN.** Phones,
  Macs, Windows and Chromebooks there find "Office Laser @ Main house" as if it
  were local (mDNS: `_ipp._tcp`/`_ipps._tcp` with AirPrint TXT records,
  `_uscan._tcp` for eSCL).
- **Relays the traffic to the main site over Tailscale** (TCP relays for IPP on
  631 and for eSCL).
- **Shares its own LAN printers back.** A printer at the second site gets a
  relay port on the satellite, and the main portal can add it as a CUPS queue
  with one click. The satellite follows the printer when its DHCP address
  changes, by MAC address or by mDNS name.
- **Reports its health.** It has a status page, `/healthz` and heartbeats;
  the main portal's **Sites** page shows online state and last contact.

The satellite needs no CUPS and no SANE. It runs Node.js with no npm
packages, plus avahi-daemon.

## Architecture

```
 Second site LAN                          tailnet (WireGuard)              Main site
 ───────────────                          ───────────────────              ─────────
 iPhone / Windows / Chromebook
   │  mDNS: "Office Laser @ Main"  ◄── avahi service files
   │  IPP  → satellite:631 ─────────► relay ──────────────────────────► CUPS :631
   │  eSCL → satellite:8090 ────────► relay ──────────────────────────► AirSane :8090
   │
 Local printer (DHCP, no reservation)
   ▲                                                                    CUPS queue
   └──────── relay :8631 ◄─────────────────────────────────────────── ipp://<satellite>:8631/ipp/print
              (target re-resolved by MAC / mDNS name)

 Satellite ── POST /api/v1/satellite/heartbeat (every 30 s, bearer secret) ──► Portal
           ◄─ config: which printers/scanner to announce ─────────────────────
```

```mermaid
flowchart LR
  subgraph B[Second site LAN]
    C[Clients] -- mDNS --> S[Satellite]
    C -- IPP 631 / eSCL 8090 --> S
    LP[Local printer] 
  end
  subgraph M[Main site]
    P[Portal] ; CU[CUPS] ; AS[AirSane]
  end
  S -- heartbeat + config --> P
  S -- relay --> CU
  S -- relay --> AS
  CU -- "queue → satellite:8631" --> S -- relay --> LP
```

## Setup

### 1. Main site

1. Make sure the main PrinterShare is on Tailscale (*Settings → Tailscale*)
   and that MagicDNS is on. Set `PRINTERSHARE_TAILSCALE_HOST` if you want a
   specific name.
2. Let the tailnet reach the services:
   - **Printing:** add `100.64.0.0/10` to `ALLOWED_NETWORKS` in the Security
     step, or enable guest printing. CUPS then accepts jobs relayed by
     satellites. `ServerAlias *` is already set, so CUPS accepts the
     satellite's host name in requests.
   - **Scanning (optional):** set `PRINTERSHARE_ESCL_PORT=8090` (AirSane) and
     make sure AirSane's access list includes the tailnet range (guest
     scanning, or `ALLOWED_NETWORKS`).
3. Open **Sites → Add satellite**. Copy the two lines it shows:
   `SATELLITE_MAIN_HOST` and the one-time `SATELLITE_PAIRING_TOKEN`, which
   expires after 15 minutes.

### 2. Satellite (native, recommended on a Pi)

Install Tailscale on the box (`curl -fsSL https://tailscale.com/install.sh | sh && sudo tailscale up`),
then install the satellite from a checkout of this repository:

```bash
sudo SATELLITE_MAIN_HOST=<main-tailscale-name> SATELLITE_PAIRING_TOKEN=<token> \
  bash scripts/install-satellite.sh
```

`PRINTERSHARE_ROLE=satellite bash scripts/install-native.sh` does the same.
The installer:

- installs `nodejs`, `avahi-daemon` and `avahi-utils`;
- copies the code to `/opt/printershare-satellite`;
- writes `/etc/printershare/satellite.env` (mode 0600);
- enables `printershare-satellite.service`, plus a health-check timer every
  5 minutes.

Status page: `http://<satellite-ip>:8088/`.

### 2b. Satellite (Docker)

The host needs Tailscale and avahi-daemon installed natively.

```bash
cp satellite.env.example satellite.env     # fill in main host + token
docker compose -f docker-compose.satellite.yml up -d --build
```

The slim image (`portal/Dockerfile.satellite`) is built for amd64, arm64 and
arm/v7 by the release workflow. The container uses host networking, writes
its service files into the host's `/etc/avahi/services`, and keeps its state
in a volume.

### 3. Share the second site's printers back (optional)

In `satellite.env`, `|` separates printers:

```ini
# Pin by MAC: survives DHCP address changes (routers without reservations)
SATELLITE_SHARED_PRINTERS=id=Study_Laser,mac=aa:bb:cc:dd:ee:ff,relay=8631 | id=Den,mdns=HP ENVY 6000,relay=8632
# or share every IPP printer found on the LAN (relay ports from 8631, remembered)
SATELLITE_SHARED_PRINTERS=auto
```

Each entry has these fields:

| Field | Required | Meaning |
|---|---|---|
| `id` | yes | Queue-safe name |
| `relay` | yes | Port on the satellite |
| `mac`, `mdns`, `host` | at least one | How to find the printer |
| `port` | no | Printer's IPP port (default 631) |
| `rp` | no | Resource path (default `ipp/print`) |
| `name` | no | Display name |

The main **Sites** page then lists the printer with **Add as queue**. That
creates `ipp://<satellite-tailscale-ip>:<relay>/<rp>` as an IPP Everywhere
queue, which the main site shares like any other.

## Configuration reference (satellite)

| Variable | Default | Meaning |
|---|---|---|
| `PRINTERSHARE_ROLE` | — | Must be `satellite` |
| `SATELLITE_MAIN_HOST` | — | Main site's Tailscale name or IP |
| `SATELLITE_MAIN_PORT` / `SATELLITE_MAIN_SCHEME` | `80` / `http` | Main portal address (the tailnet already encrypts) |
| `SATELLITE_MAIN_IPP_PORT` | `631` | Main CUPS port |
| `SATELLITE_PAIRING_TOKEN` | — | One-time token; unused after pairing |
| `SATELLITE_NAME` | host name | Shown on the main Sites page |
| `SATELLITE_SITE_LABEL` | `PrinterShare` | Suffix of the announced names |
| `SATELLITE_IPP_PORT` / `SATELLITE_ESCL_PORT` | `631` / `8090` | LAN-side relay ports (`0` = off) |
| `SATELLITE_LAN_NETWORKS` | private ranges | Who may use the LAN-side relays |
| `SATELLITE_TAILNET_NETWORKS` | Tailscale ranges | Who may use the shared-back relays |
| `SATELLITE_SHARED_PRINTERS` | — | See above |
| `SATELLITE_SHARE_PORT_BASE` | `8631` | First port for `auto` sharing |
| `SATELLITE_STATUS_PORT` / `SATELLITE_STATUS_BIND` | `8088` / `0.0.0.0` | Status page (`0` = off) |
| `SATELLITE_AVAHI_DIR` | `/etc/avahi/services` | Where service files go |
| `SATELLITE_STATE_DIR` | `/var/lib/printershare-satellite` | Pairing state |
| `SATELLITE_DISCOVERY_SEC` | `60` | LAN re-scan interval |

The main site's own settings are listed in [configuration.md](configuration.md):
`SATELLITE_ALLOWED_NETWORKS`, `PRINTERSHARE_ESCL_PORT` and
`SATELLITE_ANNOUNCE_IPPS`.

## Security model

- **Tailnet only.** The satellite API (`/api/v1/satellite/*`) answers only
  source addresses in `SATELLITE_ALLOWED_NETWORKS`; the default is
  `100.64.0.0/10`, `fd7a:115c:a1e0::/48` and loopback. Don't publish the
  portal on the internet; keep it on the LAN and the tailnet.
- **Pairing.**
  - The token is 32 random bytes, valid for 15 minutes and usable once. It is
    stored only as a SHA-256 hash, and at most 10 can be pending.
  - Pairing issues a per-satellite 256-bit secret. The main site stores only
    its hash; the satellite keeps it in `state.json` (0600).
  - **Remove** on the Sites page revokes the secret.
- **Authenticated calls.** Every heartbeat carries
  `Authorization: Bearer <id>.<secret>`, which is compared in constant time.
- **Rate limits.** Pairing is limited to 10 per minute per address and
  heartbeats to 120 per minute.
- **Input validation.** Every field is checked: ids, ports, resource paths
  without `..`, MACs, list sizes, no control characters. Bad input gets a 400
  and never reaches a shell, a file or CUPS. Queues are created with an
  `lpadmin` argument array. The queue URI uses the satellite's observed
  tailnet address, not a host name the satellite claims.
- **Not an open proxy.**
  - Each relay has one fixed target chosen by the satellite: the main host's
    IPP/eSCL port, or the configured local printer. There is no CONNECT, no
    Host-based routing, and the client cannot choose a destination.
  - Sources are allow-listed: LAN ranges for the relays to the main site, the
    tailnet for the shared-back relays.
  - Targets must pass a policy: the main host itself, or a private LAN
    address. A spoofed mDNS answer therefore cannot redirect traffic to the
    internet.
- **Print authentication still applies.** When guest printing is off, the
  records say `air=username,password` and CUPS on the main site asks for the
  print login as usual.
- **Least privilege.** The systemd unit runs with only `CAP_NET_BIND_SERVICE`,
  `ProtectSystem=strict`, and write access limited to `/etc/avahi/services`
  and its state directory.

## Troubleshooting

**The printer doesn't appear on the second site's devices.**

- Check the status page (`:8088`). Is it paired, and was the last contact
  recent? Are there files in `/etc/avahi/services/printershare-*.service`?
- Run `avahi-browse -rt _ipp._tcp` on another Linux box on that LAN.
- Guest Wi-Fi and "client isolation" block mDNS between devices. Put the
  satellite on the same network as the clients.
- Mesh systems and some ISP routers filter multicast between 2.4 and 5 GHz
  bands or between Wi-Fi and Ethernet. Try another port or band.

**Windows doesn't find the relayed scanner.**

- Windows 10/11 discovers eSCL scanners through `_uscan._tcp` under
  *Settings → Bluetooth & devices → Printers & scanners → Add device*, but
  only for "network discovery"-enabled (Private) networks. Set the network
  profile to **Private**.
- Windows' built-in scan dialog prefers WSD, which is not relayed. Use the
  **Windows Scan** app, or open the scanner as a device once it is added.
- If it still doesn't show, scan from the main portal's web scanner
  (`http://<main-tailscale-name>/scanner/`) or the portal's Scan page.

**Printing works at first, then fails after a router restart.**

- Many ISP routers (including some that offer no DHCP reservations) hand out
  new addresses. For shared-back printers, pin them with `mac=`; the relay then
  re-resolves on every connection failure.
- For the satellite itself, the clients use its mDNS name, so its own address
  changing is fine. Tailscale keeps its tailnet IP stable.

**Jobs reach the main site but are rejected (403 / "client-error-not-authorized").**

Add the tailnet range to `ALLOWED_NETWORKS` (Security step), or enable guest
printing. Check `journalctl -u cups` on the main site for the source address.

**The satellite says "rejected our credentials".**

It was removed on the main site, or the main site's data was reset. Create
a new token on **Sites**, put it in `satellite.env`, delete
`/var/lib/printershare-satellite/state.json` and restart the service.

**Port 631 is already in use on the satellite.**

CUPS is installed on the box. Either remove it, or set
`SATELLITE_IPP_PORT=8631` and keep in mind that some clients assume 631.

**Health check.**

- Native: `systemctl status printershare-satellite-health.timer` and
  `journalctl -u printershare-satellite`.
- Docker: `docker inspect --format '{{.State.Health.Status}}' ps-satellite`.
- `/healthz` returns 503 while unpaired, when the main site has been silent
  for 3 heartbeats, or when a relay isn't listening.
