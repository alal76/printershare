# Security Policy

## Supported Versions

Only the latest commit on `main` receives security fixes.

## Reporting a Vulnerability

**Do not** open a public GitHub issue for security vulnerabilities.

Instead, open a [GitHub private security advisory](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing/privately-reporting-a-security-vulnerability)
or e-mail the maintainer listed in the repository profile.

Include:
- A clear description of the vulnerability
- Steps to reproduce
- Potential impact
- Suggested fix (if you have one)

You can expect an acknowledgement within 72 hours and a patch within 14 days for critical issues.

---

## Security Architecture

| Layer | Mechanism |
|---|---|
| **Portal authentication** | Cookie-based HMAC-SHA256 session token with timing-safe comparison |
| **Security step (wizard)** | Mandatory step of the setup wizard, re-runnable at Settings → Security. Sets a strong admin password, keeps auth on, restricts clients to a CIDR allow-list and applies explicit per-service guest opt-ins to the real CUPS / Samba / NFS / AirSane / portal configuration (see below) |
| **First-login enforcement** | While the default `changeme` password is active, the server answers every authenticated API call except change-password and logout with `403 {reason: "password_change_required"}`; `/auth/me` reports the flag so the SPA routes to the change page even after a reload. The Security step refuses to apply until the default (or any password failing the policy) is replaced |
| **Session lifetime** | `PORTAL_SESSION_TTL` seconds (default 8 h, clamped to 5 min – 30 days) for both the signed token and the cookie `Max-Age` |
| **Password policy** | Admin password: at least 12 characters, not a known default, not the username, and either 16+ characters or three character classes. Samba / print / CUPS-admin passwords that are empty, short or known defaults are replaced with random ones and shown once |
| **Brute-force protection** | In-memory sliding window: 10 failed logins per client IP per 15 minutes. The client IP is `req.ip` with Express `trust proxy` limited to our own nginx (loopback natively, its fixed compose address in Docker; `TRUST_PROXY` overrides), so spoofed `X-Forwarded-For` entries cannot rotate the key |
| **API authorisation** | Every `/api/v1/*` route (except `/auth/login`, `/auth/me`, `/auth/config`, `/auth/verify` and `/health`) requires a valid session. Optional exception: `PORTAL_PUBLIC_SETUP=true` opens read-only `GET /api/v1/setup*` (see below) |
| **Secure cookie** | `Secure` flag is set automatically when the request arrived over HTTPS (`X-Forwarded-Proto: https` from the trusted nginx) or `PORTAL_SECURE_COOKIES=true` is set |
| **Secrets on command lines** | None: the Tailscale auth key goes to `tailscale up --auth-key=file:<0600 temp file>`, cloud-backup OAuth tokens / S3 keys are written directly into rclone's config file (0600, atomic rename; `lib/rclone-config.js`) instead of `rclone config create` arguments, Samba/print passwords go to `smbpasswd`/`chpasswd` over stdin, and the client scripts use a root-only CIFS credentials file or let the OS prompt |
| **Scan UI gate** | nginx `auth_request` sends every `/scanner/` (and, on native installs, `/escl/`) request to `/api/v1/auth/verify?scope=scan`; without a portal session (or guest scanning switched on) the request is redirected to the login page. scanservjs itself only listens on loopback |
| **Shell injection prevention** | All child processes use `spawn(cmd, [args])` — user data is never interpolated into shell strings |
| **Settings allow-list** | Only keys in `ALLOWED_SETTINGS` in `portal/server/routes/settings.js` can be written to `.env` |
| **HTML output** | `v-html` is not used in Vue components; user-facing text goes through text interpolation |
| **Secrets in repo** | No secrets committed; `.env` and `portal.env` are `.gitignore`d |
| **PPD upload validation** | Printer driver uploads (`POST /devices/printer/:name/ppd`) are capped at 512KB, must have a `.ppd` extension, and are rejected unless they start with the `*PPD-Adobe:` magic header — plain-text CUPS config, never an executable |
| **No arbitrary driver execution** | Driver installs only ever come from apt (Debian-packaged) or a user-supplied PPD text file; nothing fetches or runs a vendor installer binary. SANE scanner backends are native code with no equivalent upload path, deliberately, to avoid accepting arbitrary code to `dlopen()` as root |
| **Unattended driver installs** | `printershare-hotplug.timer` polls USB changes every 20s and runs `apt-get install` as root for any matched quirks-catalogue package — scoped to the curated `device-quirks.json` catalogue, not arbitrary packages |
| **Audit logging** | Every mutating `/api/v1/*` request (printer/scanner changes, settings updates, driver installs, logins) is logged with the acting user, IP, and status — `journalctl -u printershare-portal -g audit`. Request bodies are never logged, so PATCH `/settings` payloads (which can contain passwords/tokens) never appear in logs |
| **Generated installers** | Setup scripts are built from strictly validated queue names (`[A-Za-z0-9][A-Za-z0-9_.-]*`) and a validated host (hostname / IPv4 / [IPv6] + optional port, from `PRINTERSHARE_HOST` or the `Host` header); every value is additionally emitted with the target language's literal quoting (POSIX single quotes, PowerShell verbatim strings incl. typographic quotes); the `.bat` wrapper only accepts URL-safe characters |
| **Satellite API** | `/api/v1/satellite/*` answers only `SATELLITE_ALLOWED_NETWORKS` (default Tailscale ranges + loopback), is rate-limited per IP, and validates every field. Pairing tokens are single-use, expire after 15 min and are stored as SHA-256 hashes; each satellite gets its own 256-bit secret (hash stored, constant-time check, revoked by *Remove*). Satellite relays have fixed targets (main host or a configured LAN printer), allow-listed sources and a target policy, so they are not open proxies. See [docs/satellite.md](docs/satellite.md#security-model) |
| **AirPrint profiles** | `.mobileconfig` downloads contain only a `com.apple.airprint` payload (host, port, `printers/<queue>`, ForceTLS). Queue and host are validated and every value is XML-escaped; control characters are rejected. Profiles are **unsigned**, so iOS shows them as "Unverified"; they carry no certificates, VPN or account settings |
| **Driver file serving** | Files under `DRIVERS_DIR/<queue>/<os>/<file>` are served only after per-component validation and a real-path check (symlinks resolved) that keeps the result inside `DRIVERS_DIR`; always as `application/octet-stream` attachments with `nosniff`. Vendor driver binaries are never shipped in the repo |
| **Bounded log retention** | journald is capped at 200MB / 2 weeks (`journald.conf.d/printershare.conf`) and the plain log files the shell-script side writes (hotplug, scan-purge, scheduled backups) are rotated weekly, 4 generations, via `/etc/logrotate.d/printershare` — logs can't silently fill the disk |

---

## Default-deny posture and the Security step

A fresh install denies by default. The setup wizard's **Security** step (also at
**Settings → Security → Run security setup**) is mandatory and cannot be skipped:

1. **Admin password.** Required whenever the current one is the default or fails the
   policy above. The step will not apply without it.
2. **Authentication stays on.** `PORTAL_AUTH=true` is written every time the step is applied.
3. **Allowed client networks** (`ALLOWED_NETWORKS`). A comma-separated CIDR list,
   pre-filled from the LAN subnet detected on the server and validated on the server
   (IPv4 /8–/32, IPv6 /16–/128, at most 16 entries, no `0.0.0.0/0`). Optionally adds
   the Tailscale range. CUPS, Samba, NFS and AirSane accept only these networks (plus loopback).
4. **Remote access.** Tailscale is recommended. Nothing is exposed to the internet, and
   you should not forward ports 631, 445, 2049, 80 or 443.
5. **Guest access, explicit opt-in per service, all off by default:**

| Toggle (env var) | Off (default) | On | Risk when on |
|---|---|---|---|
| Guest printing (`GUEST_PRINTING`) | CUPS requires HTTP Basic auth for print operations, using the print user `PRINT_USER`/`PRINT_PASS` (password generated and shown once) | Anonymous IPP printing from the allowed networks | Anyone on those networks can print |
| Guest scanning (`GUEST_SCANNING`) | `/scanner/` needs a portal login; AirSane (eSCL) accepts loopback only, so network eSCL scanning is disabled | `/scanner/` and eSCL open to the allowed networks | Anyone on those networks can scan and see what is left on the glass |
| Samba guest (`SAMBA_GUEST`) | `valid users = SAMBA_USER`, `map to guest = Never` | `guest ok = yes`, `map to guest = Bad User` | Anyone on those networks can read, change and delete scans |
| NFS export (`NFS_ENABLED`, `NFS_READONLY`) | Nothing exported (Docker: the `nfs` container does not run) | Scans folder exported to the allowed networks only, **read-only by default**, `root_squash` | NFS has no passwords |
| Public Drivers & setup (`PORTAL_PUBLIC_SETUP`) | `/setup` needs a login | Read-only setup downloads without login | Reveals printer names, server address and driver files |

Before anything is written, a **review screen** shows the summary and the exact
`cupsd.conf`, Samba share block, exports line and AirSane `access.conf` that will be
applied. Applying is idempotent: managed blocks sit between
`# BEGIN printershare-security` / `# END printershare-security` markers, a legacy
`[Scans]` section or wide-open `*` exports line is replaced, and the first
overwrite of each file keeps a `.pre-printershare` backup.

Where each choice is applied:

| | Native (systemd) | Docker |
|---|---|---|
| Printing | `/etc/cups/cupsd.conf` rewritten (`/admin` loopback only), print user created (`useradd`, `chpasswd` via stdin), cups restarted | `cupsd.conf` written into `ps-cups` via `docker exec -i … tee`: besides the allowed networks it accepts only the compose network (`PS_NETWORK_SUBNET`, default a fixed /24), and `/admin` only from loopback plus the portal and nginx containers' fixed addresses; `PRINT_USER`/`PRINT_PASS` in `.env`; cups recreated |
| Samba | Managed block in `/etc/samba/smb.conf`, `smbpasswd -s` via stdin, smbd restarted | In-repo `samba` image renders `smb.conf` from env (`SAMBA_GUEST`, `ALLOWED_NETWORKS`); container recreated |
| NFS | Managed line in `/etc/exports`, `exportfs -ra` | In-repo `nfs` image renders exports from env; `nfs` compose profile added or removed |
| Scanning | `/etc/airsane/access.conf`, airsane restarted; nginx `auth_request` on `/scanner/` and `/escl/` | nginx `auth_request` on `/scanner/`; eSCL from ipp-usb stays loopback-only |
| Portal | `portal.env` + live reload of auth flags | `.env` + live reload of auth flags |

The **Security** card on the Settings page shows the current posture: checks for
login required, a strong password, restricted networks, NFS off or read-only, and the
setup having been completed, plus the list of guest features switched on.

### Authenticated printing and driverless clients

With guest printing off, CUPS asks for a username and password on every print job. How clients cope:

- **iPhone/iPad and macOS** ask for the credentials once and store them in the keychain. This works.
- **Linux** (CUPS clients) prompts, or takes `lpadmin -o auth-info-required=username,password`. This works.
- **Many Android phones (Mopria / Default Print Service) and the built-in Windows IPP
  class driver cannot answer an authentication challenge.** Jobs fail or stay
  "paused". CUPS also requires encryption for authenticated requests by default
  (`DefaultEncryption Required`), so those clients must connect over `ipps://`/TLS. If you rely on these
  clients, switch **guest printing** on. Printing is then anonymous but still limited to
  the allowed networks.

---

## Hardening Checklist for Production Deployments

### 1. Run the Security step

The Security step of the setup wizard replaces the default credentials (**admin /
changeme**) with a strong password and applies the default-deny posture above. Run it
before anyone else can reach the host. On existing installs upgraded from 1.2, open
**Settings → Security → Run security setup** once.

In `/etc/printershare/portal.env` (native) or `.env` (Docker), verify:

```
PORTAL_AUTH=true
PORTAL_USER=admin
PORTAL_PASS=<strong password set via the portal>
PORTAL_SECRET=<32-byte random hex — openssl rand -hex 32>
```

### 2. Use HTTPS

Terminate TLS at nginx before the portal. Example with a self-signed cert:

```bash
openssl req -x509 -nodes -days 3650 -newkey rsa:4096 \
    -keyout /etc/ssl/private/printershare.key \
    -out    /etc/ssl/certs/printershare.crt \
    -subj   "/CN=$(hostname)"
```

nginx server block addition:

```nginx
listen 443 ssl;
ssl_certificate     /etc/ssl/certs/printershare.crt;
ssl_certificate_key /etc/ssl/private/printershare.key;
ssl_protocols       TLSv1.2 TLSv1.3;
ssl_ciphers         HIGH:!aNULL:!MD5;

server {
    listen 80;
    return 301 https://$host$request_uri;
}
```

For a publicly routable domain use [Certbot / Let's Encrypt](https://certbot.eff.org/).
For remote access with no open ports, use Tailscale (`COMPOSE_PROFILES=remote`, or
Settings → Tailscale on a native install) — see [docs/remote-access.md](docs/remote-access.md).
PrinterShare intentionally ships no public-internet tunnel.

When running behind an HTTPS proxy, set:
```
PORTAL_SECURE_COOKIES=true
```
so the portal sets the `Secure` flag on the session cookie correctly.

### 3. Restrict network exposure

- Don't expose any port to the internet. For remote access use Tailscale.
- CUPS (631), saned (6566), Samba (445) and NFS (2049) must **not** be exposed to the internet.
- Keep `ALLOWED_NETWORKS` (Security step) to the LAN subnets you actually use. It
  restricts CUPS, Samba, NFS and AirSane. NFS stays off unless you enable it.

### 4. Change Samba credentials

`make setup` and the Security step generate a random Samba password when none (or a
known default) is set. To change it manually:

```bash
smbpasswd -a scanner
```

### 5. Keep the host patched

```bash
apt-get update && apt-get upgrade -y
unattended-upgrades   # enable for automatic security patches
```

### 6. Note on unauthenticated endpoints

`GET /api/v1/health` is intentionally unauthenticated so monitoring tools and the
frontend can poll it without a session. It returns service topology (which services are
running, Tailscale IP if present). This is acceptable on a trusted LAN but exposes
internal topology if Tailscale is enabled and points to a wider network.

### 7. Drivers & setup downloads

The Drivers & setup page (`/setup`, `/api/v1/setup/*`) requires a login by default.
`PORTAL_PUBLIC_SETUP=true` is an **opt-in for trusted LANs** that lets guests
download printer installers without an account:

- Only `GET`/`HEAD` requests to `/api/v1/setup` and `/api/v1/setup/...` skip the
  session check; every other endpoint (settings, devices, scans, print, logs…) still
  requires login.
- Guests can see the shared printer/scanner names, their make/model, the server
  address, and any files you placed in `DRIVERS_DIR`. Don't put anything private there.
- Leave it `false` if the portal is reachable from networks you don't trust
  (e.g. a shared tailnet or guest Wi-Fi you don't control).
