// Beta test version v1.3.0
'use strict';

/**
 * @module routes/security
 * @description API behind the Security step of the setup wizard and the
 * "Security posture" panel in Settings.
 *
 * GET  /api/v1/security          – current posture, detected LAN subnets, password status
 * POST /api/v1/security/preview  – validate settings and return the rendered config (review screen)
 * POST /api/v1/security/apply    – validate, write config, restart services; returns per-step results
 *
 * All routes require a portal session (app.js auth middleware). Nothing is
 * applied by /preview. /apply requires a strong admin password to be set:
 * a new one must be supplied while the factory default (or any password
 * failing the policy) is still active.
 */

const os      = require('node:os');
const express = require('express');
const C       = require('../lib/security-config');
const A       = require('../lib/security-apply');
const auth    = require('../lib/auth');
const { readSessionToken, verifySessionToken } = auth;
const { setSessionCookie } = require('./auth');
const { readEnv, DOTENV_PATH } = require('../lib/env');
const deployment = require('../lib/deployment');

/**
 * Detect LAN subnets for pre-filling the allowed-network list.
 * Native: this host's interfaces. Docker: the portal container only sees
 * the Docker bridge, so ask the host-networked CUPS container instead.
 * @returns {string[]}
 */
function detectNetworks() {
  if (deployment.isNative()) return C.detectLanSubnets(os.networkInterfaces());
  try {
    return C.parseIpAddrOutput(deployment.runCupsSync(['ip', '-o', '-f', 'inet', 'addr', 'show'], 5_000));
  } catch {
    return [];
  }
}

/** True when the active admin password needs replacing before apply. */
function passwordNeedsChange() {
  return auth.isDefaultPassword() || C.passwordProblems(auth.AUTH_PASS, auth.AUTH_USER).length > 0;
}

/**
 * @param {{ detect?: typeof detectNetworks, apply?: typeof A.applySecurity, env?: () => Record<string, string> }} [deps]
 *   injectable for tests
 */
function createSecurityRouter(deps = {}) {
  const detect = deps.detect || detectNetworks;
  const apply  = deps.apply  || ((s, secrets) => A.applySecurity(s, secrets));
  const getEnv = deps.env    || (() => ({ ...readEnv(DOTENV_PATH, false) }));
  const router = express.Router();

  /**
   * GET / — current posture. Secrets are never returned.
   * @returns {200} { mode, settings, configuredAt, detectedNetworks, passwordNeedsChange, authEnabled, checks[] }
   */
  router.get('/', (_req, res) => {
    const env = getEnv();
    const current = C.settingsFromEnv({ ...env, PORTAL_PUBLIC_SETUP: env.PORTAL_PUBLIC_SETUP ?? process.env.PORTAL_PUBLIC_SETUP });
    const detected = detect();
    const checks = [
      { id: 'auth',     ok: auth.AUTH_ENABLED,           label: 'Portal login required' },
      { id: 'password', ok: !passwordNeedsChange(),      label: 'Strong admin password set' },
      { id: 'networks', ok: current.allowedNetworks.length > 0, label: 'Client networks restricted' },
      { id: 'nfs',      ok: !current.nfsEnabled || current.nfsReadOnly, label: 'NFS off or read-only' },
      { id: 'wizard',   ok: Boolean(current.configuredAt), label: 'Security setup completed' },
    ];
    res.json({
      mode:                deployment.isNative() ? 'native' : 'docker',
      settings:            current,
      configuredAt:        current.configuredAt,
      detectedNetworks:    detected,
      suggestedNetworks:   current.allowedNetworks.length ? current.allowedNetworks.filter(c => c !== C.TAILSCALE_CIDR) : detected,
      tailscaleCidr:       C.TAILSCALE_CIDR,
      passwordNeedsChange: passwordNeedsChange(),
      authEnabled:         auth.AUTH_ENABLED,
      checks,
    });
  });

  /**
   * POST /preview — body `{ settings }`. Validates and renders; applies nothing.
   * @returns {200} { settings, files: { cupsd, smbBlock, exportsBlock, airsane }, env }
   * @returns {400} { errors[] }
   */
  router.post('/preview', (req, res) => {
    const v = C.validateSecuritySettings(req.body?.settings);
    if (!v.ok) return res.status(400).json({ error: v.errors[0], errors: v.errors });
    const env = getEnv();
    const native = deployment.isNative();
    const r = A.renderAll(v.settings, {
      native,
      scansPath:  native ? (env.SCANS_PATH || process.env.SCANS_PATH || '/srv/printershare/scans') : '/shared',
      sambaUser:  env.SAMBA_USER || 'scanner',
      sambaShare: env.SAMBA_SHARE || 'Scans',
      existing:   { smb: '', exports: '' },
    });
    return res.json({
      settings: v.settings,
      files: {
        cupsd:        r.cupsd,
        smbBlock:     r.smbBlock.join('\n'),
        exportsBlock: r.exportsBlock.join('\n') || '(nothing exported)',
        airsane:      r.airsane,
      },
      env: C.buildEnvPatch(v.settings),
    });
  });

  /**
   * POST /apply — body `{ settings, adminPassword? }`.
   * @returns {200} { ok, steps[], generated } generated = one-time display of new service passwords
   * @returns {400} validation errors (settings or password policy)
   */
  router.post('/apply', (req, res) => {
    const v = C.validateSecuritySettings(req.body?.settings);
    if (!v.ok) return res.status(400).json({ error: v.errors[0], errors: v.errors });
    const adminPassword = req.body?.adminPassword;
    if (adminPassword !== undefined && adminPassword !== '') {
      if (typeof adminPassword !== 'string') return res.status(400).json({ error: 'adminPassword must be a string' });
      const problems = C.passwordProblems(adminPassword, auth.AUTH_USER);
      if (problems.length) return res.status(400).json({ error: `Admin password ${problems[0]}`, errors: problems });
    } else if (passwordNeedsChange()) {
      return res.status(400).json({ error: 'Set a new strong admin password — the current one is the default or too weak' });
    }
    const sambaPassword = typeof req.body?.sambaPassword === 'string' ? req.body.sambaPassword : undefined;
    const result = apply(v.settings, { adminPassword: adminPassword || undefined, sambaPassword });
    // Auth is now on. Whoever was allowed to call this endpoint (auth was off
    // during first setup, or they hold a valid session) keeps a session so the
    // wizard can finish without an unexpected login prompt.
    if (!readSessionToken(req) || !verifySessionToken(readSessionToken(req))) {
      setSessionCookie(res, req, auth.createSessionToken(auth.AUTH_USER));
    }
    return res.status(result.ok ? 200 : 207).json(result);
  });

  return router;
}

module.exports = createSecurityRouter();
module.exports.createSecurityRouter = createSecurityRouter;
