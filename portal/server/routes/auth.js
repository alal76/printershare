// Beta test version v1.3.0
'use strict';

/**
 * @module server/routes/auth
 * @description Portal login/session endpoints, mounted at /api/v1/auth.
 *
 *   GET  /config           auth on/off, username hint, guest-setup flag (public)
 *   GET  /me               current session status (public)
 *   GET  /verify           nginx auth_request check for /scanner/ + /escl/ (public)
 *   POST /login            check credentials, set the ps_session cookie (public)
 *   POST /change-password  change the admin password (session required)
 *   POST /logout           clear the session cookie
 *
 * "Public" = allow-listed in app.js's requireApiAuth. Failed logins are
 * rate-limited per client IP (in memory, reset on restart).
 */

const router = require('express').Router();
// AUTH_ENABLED is read through the module object (`authLib.AUTH_ENABLED`, a
// live getter) so runtime toggles from Settings and the Security step take
// effect immediately; destructuring it would freeze the load-time value.
const authLib = require('../lib/auth');
const {
  AUTH_USER,
  isDefaultPassword,
  setRuntimePassword,
  createSessionToken,
  verifyCredentials,
  readSessionToken,
  verifySessionToken,
} = require('../lib/auth');
const { writeEnvPatch, DOTENV_PATH } = require('../lib/env');

// ── Brute-force protection (in-memory sliding window) ────────────────────
// Max 10 failed attempts per IP in a 15-minute window.
const LOGIN_MAX_ATTEMPTS = 10;
const LOGIN_WINDOW_MS    = 15 * 60 * 1000; // 15 min

/** @type {Map<string, { count: number, windowStart: number }>} */
const loginAttempts = new Map();

/**
 * Client IP for rate limiting. `req.ip` honours X-Forwarded-For only for hops
 * listed in app.js's `trust proxy` (our nginx), so a client talking to the
 * portal directly, or adding its own X-Forwarded-For entries in front of
 * nginx's, cannot change the key.
 * @param {import('express').Request} req
 * @returns {string}
 */
function getClientIp(req) {
  return req.ip || req.socket.remoteAddress || 'unknown';
}

/**
 * @param {string} ip
 * @returns {boolean} true if `ip` has used up its failed attempts in the
 *          current window (starts a fresh window if the old one expired)
 */
function isRateLimited(ip) {
  const now   = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.windowStart > LOGIN_WINDOW_MS) {
    loginAttempts.set(ip, { count: 0, windowStart: now });
    return false;
  }
  return entry.count >= LOGIN_MAX_ATTEMPTS;
}

/** Count one failed login for `ip` (opens a new window if needed). @param {string} ip */
function recordFailedAttempt(ip) {
  const now   = Date.now();
  const entry = loginAttempts.get(ip);
  if (!entry || now - entry.windowStart > LOGIN_WINDOW_MS) {
    loginAttempts.set(ip, { count: 1, windowStart: now });
  } else {
    entry.count += 1;
  }
}

/** Forget failed attempts after a successful login. @param {string} ip */
function clearAttempts(ip) {
  loginAttempts.delete(ip);
}

/**
 * Set the `ps_session` cookie (HttpOnly, SameSite=Lax, 8h). `Secure` is
 * added for HTTPS requests or when PORTAL_SECURE_COOKIES=true.
 * @param {import('express').Response} res
 * @param {import('express').Request} req
 * @param {string} token from createSessionToken()
 */
function setSessionCookie(res, req, token) {
  // Use Secure only when the request actually arrived over HTTPS (either
  // directly or via a reverse proxy that sets X-Forwarded-Proto).
  // req.secure honours X-Forwarded-Proto only from trusted proxies (app.js).
  const isHttps = req.secure || String(process.env.PORTAL_SECURE_COOKIES || '').toLowerCase() === 'true';
  const attrs = [
    `ps_session=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    isHttps ? 'Secure' : '',
    `Max-Age=${authLib.SESSION_TTL_SECONDS}`, // same lifetime as the token (PORTAL_SESSION_TTL)
  ].filter(Boolean);
  res.setHeader('Set-Cookie', attrs.join('; '));
}

/** Expire the `ps_session` cookie. @param {import('express').Response} res */
function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', 'ps_session=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
}

/**
 * GET /api/v1/auth/config — what the login page needs before signing in.
 * @returns 200 `{ authEnabled, usernameHint, publicSetup }`
 */
router.get('/config', (_req, res) => {
  res.json({
    authEnabled:  authLib.AUTH_ENABLED,
    usernameHint: AUTH_USER,
    publicSetup:  String(process.env.PORTAL_PUBLIC_SETUP || '').toLowerCase() === 'true',
  });
});

/**
 * GET /api/v1/auth/me — session status for the SPA's router guard.
 * @returns 200 `{ authenticated: true, authEnabled, user, mustChangePassword }` (user is
 *          'anonymous' when auth is off); 401 `{ authenticated: false,
 *          authEnabled: true }` without a valid session.
 */
router.get('/me', (req, res) => {
  if (!authLib.AUTH_ENABLED) {
    return res.json({ authenticated: true, authEnabled: false, user: 'anonymous' });
  }
  const payload = verifySessionToken(readSessionToken(req));
  if (!payload) return res.status(401).json({ authenticated: false, authEnabled: true });
  return res.json({ authenticated: true, authEnabled: true, user: payload.sub, mustChangePassword: isDefaultPassword() });
});

/**
 * GET /api/v1/auth/verify?scope=scan — nginx `auth_request` subrequest for
 * the scanservjs UI (/scanner/) and the AirSane eSCL proxy (/escl/).
 * 204 = allow (auth disabled, guest scanning enabled via the Security
 * wizard, or a valid session cookie); 401 = deny (nginx redirects to login).
 * GUEST_SCANNING is read live so wizard changes apply without a restart.
 * Public on purpose (listed in app.js) — it only answers yes/no.
 */
router.get('/verify', (req, res) => {
  if (!authLib.AUTH_ENABLED) return res.status(204).end();
  if (req.query.scope === 'scan' && String(process.env.GUEST_SCANNING || '').toLowerCase() === 'true') {
    return res.status(204).end();
  }
  return verifySessionToken(readSessionToken(req)) ? res.status(204).end() : res.status(401).end();
});

/**
 * POST /api/v1/auth/login
 * Body: `{ username, password }`
 * @returns 200 `{ ok, authEnabled, user, mustChangePassword }` + session
 *          cookie (mustChangePassword = still the factory default);
 *          200 `{ ok, authEnabled: false }` without a cookie when auth is
 *          off; 401 bad credentials; 429 rate-limited.
 */
router.post('/login', (req, res) => {
  const { username, password } = req.body || {};
  if (!authLib.AUTH_ENABLED) {
    return res.json({ ok: true, authEnabled: false, user: 'anonymous' });
  }
  const ip = getClientIp(req);
  if (isRateLimited(ip)) {
    return res.status(429).json({ error: 'Too many login attempts. Try again later.' });
  }
  if (!verifyCredentials(String(username || ''), String(password || ''))) {
    recordFailedAttempt(ip);
    return res.status(401).json({ error: 'Invalid credentials' });
  }
  clearAttempts(ip);
  const token = createSessionToken(String(username));
  setSessionCookie(res, req, token);
  return res.json({ ok: true, authEnabled: true, user: username, mustChangePassword: isDefaultPassword() });
});

/**
 * POST /api/v1/auth/change-password
 * Body: `{ currentPassword, newPassword }` (new one ≥ 8 chars)
 * Writes PORTAL_PASS to the env file and applies it in-process.
 * @returns 200 `{ ok: true }`; 400 too short; 401 no session or wrong
 *          current password.
 */
router.post('/change-password', (req, res) => {
  if (!authLib.AUTH_ENABLED) return res.json({ ok: true });
  const payload = verifySessionToken(readSessionToken(req));
  if (!payload) return res.status(401).json({ error: 'Authentication required' });

  const { currentPassword, newPassword } = req.body || {};
  if (!verifyCredentials(String(payload.sub), String(currentPassword || ''))) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  const np = String(newPassword || '');
  if (np.length < 8) {
    return res.status(400).json({ error: 'New password must be at least 8 characters' });
  }
  // Persist to .env so it survives restarts.
  writeEnvPatch({ PORTAL_PASS: np }, DOTENV_PATH);
  // Apply immediately without requiring a restart.
  setRuntimePassword(np);
  return res.json({ ok: true });
});

/**
 * POST /api/v1/auth/logout — clear the cookie (the token itself is not
 * revoked; it expires on its own).
 * @returns 200 `{ ok: true }`
 */
router.post('/logout', (_req, res) => {
  clearSessionCookie(res);
  res.json({ ok: true });
});

module.exports = router;
// Shared with routes/security.js (keeps the admin signed in after the
// Security step turns authentication on).
module.exports.setSessionCookie = setSessionCookie;
