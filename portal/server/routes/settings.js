// Beta test version v1.3.0
'use strict';

/**
 * @module routes/settings
 * @description REST endpoints for reading and writing the runtime env file
 * (lib/env DOTENV_PATH: `/config/.env` in Docker mode,
 * `/etc/printershare/portal.env` in native mode). Session auth required.
 *
 * GET  /api/v1/settings                  – all keys (sensitive values redacted)
 * PATCH /api/v1/settings                 – merge a partial key-value object
 *                                          into the file (ALLOWED_SETTINGS
 *                                          keys only; others are dropped)
 * POST /api/v1/settings/tailscale/login  – interactive Tailscale login URL
 * POST /api/v1/settings/tailscale/logout – drop the Tailscale identity
 *
 * Most keys only take effect after a service restart; the exceptions that
 * are hot-applied are listed in the PATCH handler. Network / guest access
 * (ALLOWED_NETWORKS etc.) is not edited here but via the Security step
 * (routes/security.js, lib/security-config.js).
 */

const router = require('express').Router();
const { tailscaleUpWithKey } = require('../lib/tailscale');
const { spawn, execFile } = require('node:child_process');
const { readEnv, writeEnvPatch, REDACT_PLACEHOLDER } = require('../lib/env');
const { setRuntimeAuth, setRuntimePassword } = require('../lib/auth');
const { isNative } = require('../lib/deployment');

const { parseHost } = require('../lib/setup-scripts');

/** Keys the Settings page may write; anything else in a PATCH is ignored. */
const ALLOWED_SETTINGS = new Set([
  'NGINX_HTTP_PORT',
  'NGINX_HTTPS_PORT',
  'CUPS_HOST',
  'CUPS_PORT',
  'SAMBA_WORKGROUP',
  'SAMBA_SHARE',
  'SAMBA_PASS',
  'PORTAL_SECRET',
  'PORTAL_AUTH',
  'PORTAL_PASS',
  'PORTAL_USER',
  'TAILSCALE_AUTH_KEY',
  'PORTAL_PUBLIC_SETUP',
  'PRINTERSHARE_HOST',
  'PRINTERSHARE_TAILSCALE_HOST',
  'CUPS_PUBLIC_PORT',
  'COMPOSE_PROFILES',
  'RCLONE_GDRIVE_REMOTE',
  // Cloud Backup wizard step (read by scan-save-upload.sh).
  'RCLONE_ENABLED',
  'RCLONE_PROVIDER',
  'RCLONE_BUCKET',
  'RCLONE_ONEDRIVE_REMOTE',
  'SCANS_HOST_PATH',
  'SCANS_RETENTION_DAYS',
  'CUPS_EXTRA_PACKAGES',
  'LOG_LEVEL',
]);

/** @param {string|number} raw @returns {boolean} integer in 1–65535 */
function isValidPort(raw) {
  const n = Number.parseInt(String(raw), 10);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}


/**
 * 0 (or blank, handled by caller) means "keep forever".
 * @param {string|number} raw
 * @returns {boolean} integer in 0–3650
 */
function isValidRetentionDays(raw) {
  const n = Number.parseInt(String(raw), 10);
  return Number.isInteger(n) && n >= 0 && n <= 3650;
}

/**
 * Per-key validation (ports, password length, retention days, booleans,
 * host, log level). Keys without a rule are accepted as-is.
 * @param {string} key
 * @param {string} val
 * @throws {Error} with a user-facing message if the value is invalid
 */
function validateValue(key, val) {
  if (key.endsWith('_PORT') && !isValidPort(val)) {
    throw new Error(`Invalid port for ${key}`);
  }
  if (key === 'RCLONE_ENABLED' && !['', '0', '1'].includes(val)) {
    throw new Error('RCLONE_ENABLED must be 0 or 1');
  }
  if (key === 'RCLONE_PROVIDER' && !['', 'dropbox', 'gdrive', 'onedrive', 's3'].includes(val)) {
    throw new Error('RCLONE_PROVIDER must be dropbox, gdrive, onedrive or s3');
  }
  // Remote path/bucket: plain path characters only, no "..", no leading "-".
  if (key === 'RCLONE_BUCKET' && val &&
      (!/^[A-Za-z0-9][A-Za-z0-9._/ -]{0,199}$/.test(val) || val.split('/').includes('..'))) {
    throw new Error('RCLONE_BUCKET must be a plain path like my-bucket/scans');
  }
  if (key === 'PORTAL_PASS' && val && val.length < 8) {
    throw new Error('PORTAL_PASS must be at least 8 characters');
  }
  if (key === 'SCANS_RETENTION_DAYS' && val !== '' && !isValidRetentionDays(val)) {
    throw new Error('SCANS_RETENTION_DAYS must be a whole number of days (0 = keep forever)');
  }
  if (key === 'PORTAL_PUBLIC_SETUP' && val && !['true', 'false'].includes(val)) {
    throw new Error('PORTAL_PUBLIC_SETUP must be true or false');
  }
  if (key === 'PRINTERSHARE_HOST' && val && !parseHost(val)) {
    throw new Error('PRINTERSHARE_HOST must be a hostname or IP address (optionally with :port)');
  }
  if (key === 'PRINTERSHARE_TAILSCALE_HOST' && val) {
    const h = parseHost(val);
    if (!h || h.port !== null) {
      throw new Error('PRINTERSHARE_TAILSCALE_HOST must be a hostname or IP address without a port');
    }
  }
  if (key === 'LOG_LEVEL' && val && !['debug', 'info', 'warn', 'error'].includes(String(val).toLowerCase())) {
    throw new Error('LOG_LEVEL must be one of debug, info, warn, error');
  }
}

/**
 * Reduce a client PATCH body to allowed, validated string values. Drops
 * unknown keys, non-string/number values and the redaction placeholder.
 * Exported for tests.
 * @param {Record<string, unknown>} patch
 * @returns {Record<string, string>}
 * @throws {Error} from validateValue() on the first invalid value
 */
function sanitizePatch(patch) {
  const clean = {};
  for (const [key, value] of Object.entries(patch)) {
    if (!ALLOWED_SETTINGS.has(key)) continue;
    if (typeof value !== 'string' && typeof value !== 'number') continue;

    const val = String(value);
    // Never write the redacted placeholder back — it means the client loaded
    // the value as a secret, didn't change it, and is sending the sentinel.
    if (val === REDACT_PLACEHOLDER) continue;
    validateValue(key, val);
    clean[key] = val;
  }
  return clean;
}

/**
 * GET /api/v1/settings
 * @returns {Record<string, string>} All .env keys; sensitive values replaced
 *   with {@link REDACT_PLACEHOLDER}.
 */
router.get('/', (_req, res) => {
  res.json(readEnv(undefined, true));
});

/**
 * PATCH /api/v1/settings
 * Body: `{ KEY: value, ... }` — key-value pairs to update.
 * Hot-applied without restart: PORTAL_AUTH, PORTAL_PASS, PORTAL_PUBLIC_SETUP,
 * PRINTERSHARE_HOST, PRINTERSHARE_TAILSCALE_HOST, CUPS_PUBLIC_PORT, and (native mode) TAILSCALE_AUTH_KEY,
 * which runs `tailscale up` in the background (key passed via a private
 * temp file, see lib/tailscale.js — never on the command line).
 * @returns 200 `{ ok: true }`; 400 `{ error }` if the body is not an object,
 *          contains no allowed keys, or a value fails validation.
 */
router.patch('/', (req, res) => {
  const patch = req.body;
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    return res.status(400).json({ error: 'Expected a JSON object' });
  }
  try {
    const clean = sanitizePatch(patch);
    if (Object.keys(clean).length === 0) {
      return res.status(400).json({ error: 'No valid settings provided' });
    }
    writeEnvPatch(clean);
    // Hot-apply auth changes without requiring a restart.
    if ('PORTAL_AUTH' in clean) {
      setRuntimeAuth(clean['PORTAL_AUTH'] === 'true');
    }
    // Drivers & setup options are read live from process.env.
    for (const k of ['PORTAL_PUBLIC_SETUP', 'PRINTERSHARE_HOST', 'PRINTERSHARE_TAILSCALE_HOST', 'CUPS_PUBLIC_PORT']) {
      if (k in clean) process.env[k] = clean[k];
    }
    if ('PORTAL_PASS' in clean && clean['PORTAL_PASS']) {
      setRuntimePassword(clean['PORTAL_PASS']);
    }
    // Hot-apply Tailscale auth key — connect immediately in native mode.
    if ('TAILSCALE_AUTH_KEY' in clean && isNative()) {
      // sanitizePatch ensures all values are strings; use entries() to
      // extract in a form the linter can verify is a string.
      for (const [k, v] of Object.entries(clean)) {
        if (k === 'TAILSCALE_AUTH_KEY' && v) {
          tailscaleUpWithKey(v).catch(() => { /* best-effort; status shows in Settings → Tailscale */ });
          break;
        }
      }
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(400).json({ error: String(err.message) });
  }
});

/**
 * POST /api/v1/settings/tailscale/login
 * Starts an interactive Tailscale login instead of requiring a pre-generated
 * auth key: runs `tailscale up` with no `--authkey`, which makes the
 * tailscaled daemon print a one-time login URL and then wait for the user
 * to complete authentication in *any* browser (this is a headless server —
 * there's no local browser to open it for them). We capture that URL from
 * the process's output and hand it back to the portal UI as a link; the
 * `tailscale up` process itself keeps running detached in the background
 * and connects on its own once the user finishes the login in their
 * browser (health.js's existing status poll picks up the new state).
 */
// Native mode only (400 otherwise). Responses: 200 `{ url }` login link;
// 200 `{ alreadyConnected: true }` if `tailscale up` exits 0 without one;
// 202 `{ pending: true, log }` after 15 s with neither; 500 `{ error }` if
// tailscale can't be started or exits non-zero.
router.post('/tailscale/login', (req, res) => {
  if (!isNative()) {
    return res.status(400).json({ error: 'Only available in native deployment mode' });
  }

  const child = spawn('tailscale', ['up', '--accept-routes'], {
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let buf = '';
  let responded = false;
  const URL_RE = /(https:\/\/login\.tailscale\.com\/\S+)/;

  const onData = (chunk) => {
    buf += chunk.toString();
    const m = URL_RE.exec(buf);
    if (m && !responded) {
      responded = true;
      clearTimeout(timer);
      res.json({ url: m[1] });
      // The child keeps running in the background to complete the login
      // once the user visits the URL — don't kill it, just stop listening.
      child.stdout.off('data', onData);
      child.stderr.off('data', onData);
      child.unref();
    }
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);

  child.on('error', (err) => {
    if (!responded) {
      responded = true;
      clearTimeout(timer);
      res.status(500).json({ error: `Failed to start tailscale: ${err.message}` });
    }
  });

  child.on('close', (code) => {
    if (!responded) {
      responded = true;
      clearTimeout(timer);
      if (code === 0) {
        // Already logged in / reconnected without needing a fresh login.
        res.json({ alreadyConnected: true });
      } else {
        res.status(500).json({ error: (buf || `tailscale up exited ${code}`).slice(0, 300) });
      }
    }
  });

  // If neither a URL nor an exit shows up quickly, don't hang the request
  // forever — report back what we have so far and let the client poll
  // /api/v1/health for connection status instead.
  const timer = setTimeout(() => {
    if (!responded) {
      responded = true;
      res.status(202).json({ pending: true, log: buf.slice(0, 300) });
    }
  }, 15_000);
});

/**
 * POST /api/v1/settings/tailscale/logout
 * Disconnects and clears the current Tailscale identity, so a different
 * account can be used with a fresh browser login.
 * Native mode only.
 * @returns 200 `{ ok: true }`; 400 in Docker mode; 500 `{ error }` if
 *          `tailscale logout` fails.
 */
router.post('/tailscale/logout', (_req, res) => {
  if (!isNative()) {
    return res.status(400).json({ error: 'Only available in native deployment mode' });
  }
  execFile('tailscale', ['logout'], { timeout: 10_000, encoding: 'utf8' }, (err, _stdout, stderr) => {
    if (err) return res.status(500).json({ error: (stderr || err.message).slice(0, 300) });
    res.json({ ok: true });
  });
});

module.exports = router;
module.exports.sanitizePatch = sanitizePatch;
