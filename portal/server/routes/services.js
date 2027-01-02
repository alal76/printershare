// Beta test version v1.3.0
'use strict';

/**
 * @module server/routes/services
 * @description Service lifecycle and optional-component installer, mounted
 * at /api/v1/services (session auth required via app.js).
 *
 *   GET  /components                 optional add-ons + installed flag
 *   POST /components/:name/install   install Tailscale / rclone (native only)
 *   POST /:name/{start,stop,restart} lifecycle of a SERVICE_MAP service
 *
 * Security: every name from the URL is checked against a fixed allow-list
 * (COMPONENT_DEFS / SERVICE_MAP keys) before use, and all commands are
 * argv-only spawns. Installs run as the portal's user — natively that is
 * root, since they write apt sources, systemd drop-ins and /usr/local/bin.
 * Any authenticated user can trigger them, so the portal should not be
 * exposed without auth enabled.
 */

const router = require('express').Router();
const { tailscaleUpWithKey } = require('../lib/tailscale');
const { spawn, spawnSync } = require('node:child_process');
const fs   = require('node:fs');
const os   = require('node:os');
const { startService, stopService, restartService, SERVICE_MAP, isNative } = require('../lib/deployment');
const { DOTENV_PATH } = require('../lib/env');

// Allow-list for the lifecycle routes below.
const ALLOWED_SERVICES = new Set(Object.keys(SERVICE_MAP));

// ── Optional component definitions ──────────────────────────────────────────
const COMPONENT_DEFS = {
  tailscale: {
    label: 'Tailscale VPN',
    description: 'Secure remote access from anywhere via Tailscale mesh VPN',
  },
  rclone: {
    label: 'Rclone (Cloud Backup)',
    description: 'Sync scan files to Google Drive or OneDrive',
  },
};

/**
 * Is the component's binary on PATH? (`which`, argv-only)
 * @param {string} name COMPONENT_DEFS key
 * @returns {boolean}
 */
function detectComponent(name) {
  const bins = { tailscale: 'tailscale', rclone: 'rclone' };
  const bin = bins[name];
  if (!bin) return false;
  const r = spawnSync('which', [bin], { encoding: 'utf8', timeout: 3_000 });
  return r.status === 0 && Boolean(r.stdout.trim());
}

/**
 * GET /api/v1/services/components
 * @returns 200 `{ components: [{ name, label, description, installed }], native }`
 *          — `native` tells the UI whether the Install button can work.
 */
router.get('/components', (_req, res) => {
  const components = Object.entries(COMPONENT_DEFS).map(([name, def]) => ({
    name,
    label: def.label,
    description: def.description,
    installed: detectComponent(name),
  }));
  res.json({ components, native: isNative() });
});

/**
 * POST /api/v1/services/components/:name/install
 * Long-running (apt/curl; up to several minutes) but async, so other
 * requests keep being served meanwhile.
 * @param {string} req.params.name 'tailscale' | 'rclone'
 * @returns 200 `{ ok: true, installed }`; 400 unknown component or Docker
 *          mode (components are separate containers there); 500 `{error}`
 *          with the failing command's output (≤500 chars).
 */
router.post('/components/:name/install', async (req, res) => {
  const { name } = req.params;
  if (!COMPONENT_DEFS[name]) {
    return res.status(400).json({ error: 'Unknown component' });
  }
  if (!isNative()) {
    return res.status(400).json({ error: 'Component install only available in native deployment mode' });
  }
  try {
    await installComponent(name);
    res.json({ ok: true, installed: detectComponent(name) });
  } catch (err) {
    res.status(500).json({ error: String(err.message).slice(0, 500) });
  }
});

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Async equivalent of a strict spawnSync: resolves with trimmed stdout,
 * rejects on nonzero exit. Component installs (apt-get update/install,
 * curl downloads) can run for minutes — spawnSync would block the entire
 * Node event loop, freezing every other in-flight request on the portal
 * for that whole duration.
 * @param {string} cmd @param {string[]} args argv (no shell unless cmd is
 *        literally 'bash', which is only used with a fixed script)
 * @param {number} [timeout=120000] ms; the child is killed on expiry
 * @returns {Promise<string>}
 */
function runCmd(cmd, args, timeout = 120_000) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      timeout,
      env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { stdout += d.toString('utf8'); });
    child.stderr.on('data', d => { stderr += d.toString('utf8'); });
    child.on('error', reject);
    child.on('close', (code, signal) => {
      if (code !== 0) {
        const detail = stderr || stdout || (signal ? `${cmd} terminated by signal ${signal}` : `${cmd} exited ${code}`);
        reject(new Error(detail.slice(0, 500)));
        return;
      }
      resolve(stdout.trim());
    });
  });
}

/**
 * Distro id + codename from /etc/os-release, used to pick the Tailscale apt
 * repo. Defaults to debian/bookworm when unreadable.
 * @returns {{ id: string, codename: string }}
 */
function getOsRelease() {
  let id = 'debian'; let codename = 'bookworm';
  try {
    const content = fs.readFileSync('/etc/os-release', 'utf8');
    const idM      = content.match(/^ID=["']?([^"'\s]+)["']?/m);
    const nameM    = content.match(/^VERSION_CODENAME=["']?([^"'\s]+)["']?/m);
    if (idM)   id       = idM[1];
    if (nameM) codename = nameM[1];
  } catch { /* use defaults */ }
  return { id, codename };
}

/**
 * Dispatch to the per-component installer.
 * @param {string} name
 * @returns {Promise<void>}
 */
function installComponent(name) {
  switch (name) {
    case 'tailscale':   return installTailscale();
    case 'rclone':      return installRclone();
    default: return Promise.reject(new Error(`No installer for ${name}`));
  }
}

/** Returns true when the process is running inside an LXC container. */
function isLxc() {
  try { return fs.readFileSync('/proc/1/environ', 'utf8').includes('container=lxc'); } catch { /* ignore */ }
  try { return fs.existsSync('/run/systemd/container'); } catch { /* ignore */ }
  return false;
}

/**
 * Install Tailscale from its official apt repo, enable tailscaled (with a
 * userspace-networking drop-in inside LXC / without /dev/net/tun), and — if
 * TAILSCALE_AUTH_KEY is present in the portal's .env — run `tailscale up`.
 * The key is handed over in a private temp file (lib/tailscale.js), never
 * on the command line.
 * @returns {Promise<void>}
 * @throws {Error} if any download/apt/systemctl step fails
 */
async function installTailscale() {
  const { id, codename } = getOsRelease();
  const gpgPath  = '/usr/share/keyrings/tailscale-archive-keyring.gpg';
  const listPath = '/etc/apt/sources.list.d/tailscale.list';
  await runCmd('curl', ['-fsSL', `https://pkgs.tailscale.com/stable/${id}/${codename}.noarmor.gpg`, '-o', gpgPath], 30_000);
  await runCmd('curl', ['-fsSL', `https://pkgs.tailscale.com/stable/${id}/${codename}.tailscale-keyring.list`, '-o', listPath], 30_000);
  await runCmd('apt-get', ['update', '-qq'], 60_000);
  await runCmd('apt-get', ['install', '-y', '--no-install-recommends', 'tailscale'], 300_000);
  // LXC containers lack /dev/net/tun; switch to userspace networking
  const needsUserspace = isLxc() || !fs.existsSync('/dev/net/tun');
  if (needsUserspace) {
    const overrideDir = '/etc/systemd/system/tailscaled.service.d';
    fs.mkdirSync(overrideDir, { recursive: true });
    fs.writeFileSync(`${overrideDir}/lxc-userspace.conf`,
      '[Service]\nExecStart=\nExecStart=/usr/sbin/tailscaled --tun=userspace-networking' +
      ' --state=/var/lib/tailscale/tailscaled.state' +
      ' --socket=/run/tailscale/tailscaled.sock --port=41641\n');
    await runCmd('systemctl', ['daemon-reload'], 5_000);
  }
  await runCmd('systemctl', ['enable', '--now', 'tailscaled'], 10_000);
  // Connect if auth key is already configured
  let authKey = '';
  try {
    const content = fs.readFileSync(DOTENV_PATH, 'utf8');
    const m = content.match(/^TAILSCALE_AUTH_KEY=(.+)/m);
    if (m) authKey = m[1].trim().replaceAll(/^["']|["']$/g, '');
  } catch { /* no .env yet */ }
  // A value containing '•' is the masked placeholder the Settings UI shows,
  // not a real key — skip it.
  if (authKey && !authKey.includes('\u2022')) {
    await tailscaleUpWithKey(authKey, { timeout: 30_000 }).catch(() => {
      /* best-effort \u2014 component is still "installed" even if the initial connect fails */
    });
  }
}

/** @returns {'arm64'|'amd64'} rclone download arch (other arches fall back to amd64). */
function archSuffix() {
  if (os.arch() === 'arm64') return 'arm64';
  return 'amd64';
}

/**
 * Install rclone: distro package first; if that fails, the official static
 * build from downloads.rclone.org into /usr/local/bin (unpacked under /tmp).
 * @returns {Promise<void>}
 * @throws {Error} if both methods fail
 */
async function installRclone() {
  try {
    await runCmd('apt-get', ['install', '-y', '--no-install-recommends', 'rclone'], 120_000);
  } catch {
    const arch = archSuffix();
    const url  = `https://downloads.rclone.org/rclone-current-linux-${arch}.zip`;
    await runCmd('curl', ['-fsSL', url, '-o', '/tmp/rclone.zip'], 60_000);
    await runCmd('unzip', ['-qo', '/tmp/rclone.zip', '-d', '/tmp/rclone_x'], 30_000);
    const bin = await runCmd('bash', ['-c', 'ls /tmp/rclone_x/*/rclone 2>/dev/null | head -1'], 3_000).catch(() => '');
    if (!bin) throw new Error('Could not locate rclone binary after extraction');
    await runCmd('install', ['-m', '755', bin, '/usr/local/bin/rclone'], 3_000);
    await runCmd('rm', ['-rf', '/tmp/rclone.zip', '/tmp/rclone_x'], 5_000).catch(() => {});
  }
}

// ── Service lifecycle ───────────────────────────────────────────────────────

/**
 * Shared handler for the lifecycle routes.
 * @param {(name: string) => { ok: boolean, message?: string }} action
 *        startService / stopService / restartService from lib/deployment
 * @param {import('express').Request} req  `req.params.name` must be a
 *        SERVICE_MAP key
 * @param {import('express').Response} res
 * @returns 200 `{ ok: true }`; 400 unknown service; 500 `{error}` on failure.
 *          Restarting 'portal' kills this very process, so the client may
 *          see the connection drop instead of a response.
 */
function serviceAction(action, req, res) {
  const { name } = req.params;
  if (!ALLOWED_SERVICES.has(name)) {
    return res.status(400).json({ error: 'Unknown service' });
  }
  const result = action(name);
  if (!result.ok) {
    return res.status(500).json({ error: result.message || `${action.name} failed` });
  }
  res.json({ ok: true });
}

// POST /api/v1/services/:name/start
router.post('/:name/start',   (req, res) => serviceAction(startService,   req, res));
// POST /api/v1/services/:name/stop
router.post('/:name/stop',    (req, res) => serviceAction(stopService,    req, res));
// POST /api/v1/services/:name/restart
router.post('/:name/restart', (req, res) => serviceAction(restartService, req, res));

module.exports = router;
