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

## Printing over Tailscale

Bonjour/mDNS does not cross the tailnet, so add the printer by address. Open
the portal's **Drivers & setup** page using the Tailscale address (or MagicDNS
name): the installers it generates then use that address. See
[drivers-and-setup.md](drivers-and-setup.md).

## Why there is no public tunnel

Earlier versions shipped an optional Cloudflare Tunnel profile. It was removed
in 1.3.0. A printer/scanner portal holds scanned documents and can start
print jobs and driver installs, so publishing it to the whole internet is the
wrong default for a home or small-office device. If you really need public
access, put it behind your own reverse proxy with TLS and strong
authentication, and read [SECURITY.md](../SECURITY.md) first.
