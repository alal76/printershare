<!-- Beta test version v1.3.0 -->
# Deployment, backups and logging

## Docker images

`docker-compose.yml` pulls the multi-arch (amd64 + arm64) images the release
workflow publishes to `ghcr.io` — `portal`, `cups`, `ipp-usb` and `scanservjs` —
tagged with `PRINTERSHARE_VERSION`. Every image keeps a `build:` section, so
`docker compose build` rebuilds locally. Rebuild `cups` whenever you set
`CUPS_EXTRA_PACKAGES`:

```bash
docker compose build cups && docker compose up -d cups
```

Third-party images (nginx, dockurr/samba, obeoneorg/nfs-server, paperless-ngx,
postgres, redis, tailscale) are pinned to exact versions; bump them deliberately.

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
