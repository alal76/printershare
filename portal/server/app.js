// Beta test version v1.3.0
'use strict';

/**
 * @module server/app
 * @description Builds and exports the Express application without calling
 * `app.listen()`.  Keeping the listen call in {@link module:server/index}
 * allows this module to be `require()`'d by unit-test suites (e.g. supertest)
 * without binding to a real TCP port.
 *
 * Route layout
 * ────────────
 *  GET  /health                → quick Docker HEALTHCHECK stub
 *  *    /api/v1/health         → full service-health probe (no auth)
 *  *    /api/v1/auth           → login / logout / session / nginx verify
 *  *    /api/v1/system         → system info + USB device list
 *  *    /api/v1/wizard         → setup wizard state & build SSE
 *  *    /api/v1/scans          → scan file listing / download / delete
 *  *    /api/v1/printer        → CUPS print queue & print-job submission
 *  *    /api/v1/settings       → .env read / patch
 *  *    /api/v1/logs/:service  → log SSE stream (docker logs / journalctl)
 *  *    /api/v1/services/:name → service restart
 *  *    /api/v1/devices        → USB devices, CUPS queues, scanner defaults
 *  *    /api/v1/jobs           → print job listing / control
 *  GET  /api/v1/setup          → drivers & setup downloads (optionally public)
 *  *    /api/v1/security       → Security wizard: posture, preview, apply
 *  *    /api/v1/satellites     → Sites: pair/list/remove satellites (admin)
 *  POST /api/v1/satellite/*    → satellite pairing + heartbeat (tailnet-only,
 *                                own bearer auth; see routes/satellites.js)
 *  GET  /*                     → Vue SPA fallback (index.html)
 *
 * Every /api/ route requires a valid session cookie when auth is enabled
 * (see requireApiAuth below), except health, the public auth endpoints,
 * the satellite API (which enforces its own per-satellite credentials and
 * a tailnet source check) and — when PORTAL_PUBLIC_SETUP is on — read-only
 * /api/v1/setup requests.
 */

const express = require('express');
const path    = require('node:path');
const auth = require('./lib/auth');
const { readSessionToken, verifySessionToken } = auth;
const { isPublicSetupEnabled } = require('./routes/setup');
const { makeLogger } = require('./lib/logger');

const app = express();

// Trust X-Forwarded-For only from our own nginx (loopback natively, its fixed
// compose address in Docker; see lib/network-topology.js). req.ip is then the
// real client address for audit logs and the login rate limiter, and a client
// cannot spoof it by sending its own X-Forwarded-For header.
app.set('trust proxy', require('./lib/network-topology').trustProxyList());

// ── Security / body-parsing middleware ────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: false }));

// Remove the X-Powered-By header to reduce information disclosure.
app.disable('x-powered-by');

/**
 * Opt-in guest access (PORTAL_PUBLIC_SETUP=true): read-only GETs to the
 * drivers & setup endpoints skip the session check so LAN guests can fetch
 * installers without an account. Nothing else is opened up.
 * @param {import('express').Request} req
 * @returns {boolean} true if this is a guest-eligible setup request
 */
function isPublicSetupRequest(req) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  if (req.path !== '/api/v1/setup' && !req.path.startsWith('/api/v1/setup/')) return false;
  return isPublicSetupEnabled();
}

/**
 * Global API auth gate (Express middleware). Non-/api/ paths (SPA assets)
 * always pass. Allow-listed: /api/v1/health[/*], /api/v1/auth/{login,me,
 * config,verify}, guest setup GETs, and the satellite agent / scanner-button
 * endpoints (they check their own secrets). Everything else needs a valid
 * session token (cookie, see lib/auth); on success `req.user` is set to
 * the token subject (username).
 * @returns 401 `{ error: 'Authentication required' }` when the token is
 *          missing/invalid; otherwise calls next().
 */
function requireApiAuth(req, res, next) {
  // Read live: the getter reflects runtime toggles (Settings → auth on/off).
  if (!auth.AUTH_ENABLED) return next();

  if (!req.path.startsWith('/api/')) return next();

  // Keep health and auth endpoints unauthenticated.
  if (
    req.path === '/api/v1/health' ||
    req.path.startsWith('/api/v1/health/') ||
    req.path === '/api/v1/auth/login' ||
    req.path === '/api/v1/auth/me' ||
    req.path === '/api/v1/auth/config' ||
    req.path === '/api/v1/auth/verify'
  ) {
    return next();
  }

  if (isPublicSetupRequest(req)) return next();
  // Satellites authenticate with their own bearer secret (routes/satellites.js).
  if (req.path.startsWith('/api/v1/satellite/')) return next();
  // scanbd's button script authenticates with its own token (routes/scanner-button.js).
  if (req.path === '/api/v1/scanner-button') return next();

  const payload = verifySessionToken(readSessionToken(req));
  if (!payload) return res.status(401).json({ error: 'Authentication required' });
  req.user = payload.sub;

  // Forced password change, enforced server-side: while the factory default
  // password is active, a session may only change the password or log out
  // (/auth/me and /auth/config are public above and report the flag). The
  // SPA routes to /change-password on this reason; a page reload can't skip it.
  if (auth.isDefaultPassword() && !PASSWORD_CHANGE_PATHS.has(req.path)) {
    return res.status(403).json({
      error:  'Change the default admin password first',
      reason: 'password_change_required',
    });
  }
  return next();
}

/** Endpoints a session may still use while the password must be changed. */
const PASSWORD_CHANGE_PATHS = new Set(['/api/v1/auth/change-password', '/api/v1/auth/logout']);

app.use(requireApiAuth);

// ── Request logging ─────────────────────────────────────────────────────────
// Mutating API calls (anything that isn't a GET) are logged at "info" under
// the "audit" category regardless of LOG_LEVEL — who changed what matters
// for accountability once more than one admin has access. Routine GETs
// (dashboard polling, device refreshes, health checks) are logged at
// "debug" so they're silent unless someone explicitly wants that detail.
const httpLog  = makeLogger('http');
const auditLog = makeLogger('audit');

app.use((req, res, next) => {
  const start = Date.now();
  // Capture method/path now, before any mounted sub-router runs — Express
  // rewrites req.url (and therefore req.path) to be relative to the mount
  // point while a sub-router handles the request, and by the time the
  // async 'finish' event fires that rewrite is still in effect, so reading
  // req.path live inside the callback silently logs the wrong (and
  // wrongly-classified) path.
  const { method, path } = req;
  res.on('finish', () => {
    const meta = {
      status: res.statusCode,
      ms:     Date.now() - start,
      user:   req.user || 'anonymous',
      ip:     req.ip,
    };
    const isMutation = method !== 'GET' && path.startsWith('/api/');
    if (isMutation) {
      auditLog.info(`${method} ${path}`, meta);
    } else if (path !== '/api/v1/health') {
      httpLog.debug(`${method} ${path}`, meta);
    }
  });
  next();
});

// ── API routes ────────────────────────────────────────────────────────────────
app.use('/api/v1/health',   require('./routes/health'));
app.use('/api/v1/auth',     require('./routes/auth'));
app.use('/api/v1/system',   require('./routes/system'));
app.use('/api/v1/wizard',   require('./routes/wizard'));
app.use('/api/v1/scans',    require('./routes/scans'));
app.use('/api/v1/scanner-button', require('./routes/scanner-button'));
app.use('/api/v1/printer',  require('./routes/print'));
app.use('/api/v1/settings', require('./routes/settings'));
app.use('/api/v1/logs',     require('./routes/logs'));
app.use('/api/v1/services', require('./routes/services'));
app.use('/api/v1/devices',  require('./routes/devices'));
app.use('/api/v1/jobs',     require('./routes/jobs'));
app.use('/api/v1/setup',    require('./routes/setup'));
app.use('/api/v1/security', require('./routes/security'));
const satellites = require('./routes/satellites');
app.use('/api/v1/satellites', satellites.admin);
app.use('/api/v1/satellite',  satellites.agent);

// ── Quick healthcheck endpoint (used by Docker HEALTHCHECK instruction) ───────
app.get('/health', (_req, res) => res.json({ status: 'ok' }));

// ── Serve built Vue SPA (Vite output → portal/public/) ────────────────────────
const publicDir = path.join(__dirname, '../public');
app.use(express.static(publicDir, { maxAge: '1d', etag: true }));

// ── SPA catch-all fallback ────────────────────────────────────────────────────
// Any request that does not match a static asset or an /api/ prefix is
// forwarded to index.html so that Vue Router handles client-side navigation.
// Express 5 / path-to-regexp 8 syntax: a bare '*' is no longer valid; the
// named wildcard in braces matches every path including '/'.
app.get('/{*splat}', (req, res) => {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ error: 'Not found' });
  }
  res.sendFile(path.join(publicDir, 'index.html'));
});

// ── Error handler ────────────────────────────────────────────────────────────
// Express 5 forwards rejected promises from async handlers here (Express 4
// left them unhandled). Body-parser errors keep their 4xx status (invalid
// JSON → 400, too large → 413); anything else is logged and answered with a
// generic JSON 500, never Express' HTML page with a stack trace.
const errorLog = makeLogger('http');
app.use((err, req, res, _next) => {
  const status = Number.isInteger(err && err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
  if (status === 500) errorLog.error(`${req.method} ${req.path} failed: ${err && err.stack ? err.stack : err}`);
  if (res.headersSent) return res.end();
  return res.status(status).json({ error: status === 500 ? 'Internal server error' : String(err.message || 'Bad request').slice(0, 200) });
});

module.exports = app;
