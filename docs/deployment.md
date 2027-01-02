<!-- Beta test version v1.3.0 -->
# Deployment, backups and logging

## Docker images

`docker-compose.yml` pulls the multi-arch (amd64 + arm64) images the release
workflow publishes to `ghcr.io` — `portal`, `cups`, `ipp-usb`, `scanservjs`,
`samba` and `nfs` — tagged with `PRINTERSHARE_VERSION`. Every image keeps a `build:` section, so
`docker compose build` rebuilds locally. Rebuild `cups` whenever you set
`CUPS_EXTRA_PACKAGES`:

```bash
docker compose build cups && docker compose up -d cups
```

Third-party images (nginx, paperless-ngx, postgres, redis, tailscale) are pinned to
exact versions. Dependabot (`.github/dependabot.yml`) opens weekly PRs for Docker
base images and compose images, the portal's npm packages and GitHub Actions.

### Samba and NFS images

Samba and NFS use small images built from this repository (`samba/`, `nfs/`), based
on a pinned Alpine release with Alpine's `samba` / `nfs-utils` packages:

- **Why in-repo.** The old `dperson/samba` and `erichough/nfs-server` images are
  unmaintained, and so is the `obeoneorg/nfs-server` fork (last release 2024).
  `dockurr/samba` is actively maintained but only supports guest/ACL changes through
  a mounted `smb.conf`. The Security step needs to switch guest access and the
  network allow-list from environment variables.
- **Samba** renders `smb.conf` at start from `SAMBA_USER`, `SAMBA_PASS`,
  `SAMBA_SHARE`, `SAMBA_GUEST` and `ALLOWED_NETWORKS`. It runs SMB2+ only with no
  NetBIOS, and `hosts allow` is limited to loopback plus the allowed networks. It
  refuses to start without a password unless guest access is on.
- **NFS** (compose profile `nfs`, privileged) exports `/exports/scans` to
  `ALLOWED_NETWORKS` only, read-only unless `NFS_READONLY=false`, with `root_squash`.
  It refuses to start without an allow-list. The export is the NFSv4 root, so v4 clients
  mount `<server>:/` (only TCP 2049 needed) and v3 clients mount `<server>:/exports/scans`
  (rpcbind 111 and mountd 20048 are pinned for them). The host needs the `nfsd` kernel
  module (`modprobe nfsd`).
- Both images have Docker `HEALTHCHECK`s (`smbclient -L`, and `rpcinfo` + `exportfs -v`),
  and CI starts each container and runs a mount smoke test (the `share-smoke` job).

The Security step (Settings → Security) edits these variables and recreates the
containers. Samba/NFS/CUPS settings in `.env` take effect with
`docker compose up -d samba cups` (add `--profile nfs nfs` for NFS).

### Deploy script

```bash
./scripts/deploy.sh          # git pull + build portal + restart service
```

On the LXC host this runs:
```bash
cd /opt/printershare
git pull --ff-only
cd portal && npm run build
rm -rf public && cp -r dist public
systemctl restart printershare-portal
```

### Backup & restore

A native/LXC install backs up the portal env file, CUPS config, Samba config,
the network-scanner config, portal state, and scan files (Docker mode backs
up named volumes instead — legacy path, kept for anyone still on it):

```bash
./scripts/backup.sh                  # → backups/YYYY-MM-DD_HH-MM-SS.tar.gz
./scripts/backup.sh --dest /mnt/nas
./scripts/backup.sh --exclude-scans  # config/state only — scans covered by cloud backup already
```

A `printershare-backup.timer` runs this weekly to `/var/backups/printershare`
(installed automatically by `install-native.sh` / `proxmox/install.sh`),
pruning archives older than 30 days. Restore with:

```bash
sudo bash scripts/restore.sh /var/backups/printershare/2026-08-24_03-00-00.tar.gz
```

It lists what it's about to overwrite and asks for confirmation before
touching anything (`--yes` skips the prompt for scripted use), then restarts
the affected services.

### Creating a release

```bash
./scripts/release.sh patch   # bump patch version, tag, push
./scripts/release.sh minor
./scripts/release.sh major
```

## Logging, retention & backups

Everything below is installed automatically by `install-native.sh` /
`proxmox/install.sh` — nothing here needs manual setup on a fresh install.

**Logging** — the portal logs through `server/lib/logger.js` to
stdout/stderr, which systemd captures into the journal:

```bash
journalctl -u printershare-portal -f          # everything
journalctl -u printershare-portal -f -g audit  # mutating API calls only (who changed what)
```

Every non-GET `/api/v1/*` request (printer/scanner changes, settings
updates, driver installs, logins) is logged at `audit` regardless of
`LOG_LEVEL`, with the acting user, IP, status, and duration — no request
bodies, so secrets in settings PATCHes are never logged. Routine GET
polling logs at `debug`, silent by default. journald itself is capped
(`journald.conf.d/printershare.conf`, 200MB / 2 weeks) so logs can't fill a
small LXC container's disk over time; CUPS, Samba, and nginx already ship
their own logrotate rules, and the shell-script side of this project
(hotplug detection, scan purge, scheduled backups) gets one more —
`/etc/logrotate.d/printershare` — for the plain files those write.

**Scan retention** — `printershare-scan-purge.timer` runs daily and
deletes scan files older than `SCANS_RETENTION_DAYS` (default 14, `0` =
keep forever). Configurable from Settings → Storage & Retention, or by
editing the env file directly. This is independent of the rclone cloud
backup feature — if you rely on that upload instead of local retention,
make sure `SCANS_RETENTION_DAYS` is generous enough to not race an upload.

```bash
journalctl -t printershare-scan-purge -n 20
```

**Backups** — see [Backup & restore](#backup--restore) above.
