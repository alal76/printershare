// Beta test version v1.3.0
'use strict';

/**
 * @module lib/auth
 * @description Portal login: credential check and stateless session tokens.
 *
 * - One admin account: PORTAL_USER (default "admin") / PORTAL_PASS.
 * - Enforcement is controlled by PORTAL_AUTH (default off here; the
 *   installers and the Security step set it to "true"). It can be toggled
 *   at runtime (setRuntimeAuth) — consumers must read the live
 *   `AUTH_ENABLED` getter on the exported object, not destructure it.
 * - Sessions are `<base64url(JSON {sub, exp})>.<HMAC-SHA256>` tokens signed
 *   with PORTAL_SECRET, carried in the `ps_session` cookie (or an
 *   `Authorization: Bearer` header). No server-side session store, so
 *   logout only clears the cookie; tokens stay valid until `exp`.
 * - PORTAL_SESSION_TTL (seconds, default 8h, clamped to 5 min .. 30 days)
 *   sets both the token lifetime and the cookie Max-Age.
 */

const crypto = require('node:crypto');

// Auth is DISABLED by default. Set PORTAL_AUTH=true to require login.
let _authEnabled = String(process.env.PORTAL_AUTH ?? 'false').toLowerCase() === 'true';

/**
 * Toggle login enforcement at runtime (no restart needed). Only code that
 * reads the live `AUTH_ENABLED` getter sees the change.
 * @param {boolean} enabled
 */
function setRuntimeAuth(enabled) {
  _authEnabled = Boolean(enabled);
}
const AUTH_USER = process.env.PORTAL_USER || 'admin';
const DEFAULT_PASS = 'changeme';

// Session tokens are HMAC-signed with PORTAL_SECRET. A missing secret or a
// placeholder ("changeme…", as older .env.example files shipped) is public
// knowledge and would let anyone forge a session, so in that case use a random
// per-process secret instead (sessions then don't survive a restart) and warn.
const ENV_SECRET = process.env.PORTAL_SECRET || '';
const WEAK_SECRET = ENV_SECRET.length < 16 || /^changeme/i.test(ENV_SECRET);
if (WEAK_SECRET) {
  console.warn('[auth] PORTAL_SECRET is missing or a placeholder — using a random secret for this run. ' +
    'Set PORTAL_SECRET to a long random value (e.g. `openssl rand -hex 32`) so logins survive restarts.');
}
const AUTH_SECRET = WEAK_SECRET ? crypto.randomBytes(32).toString('hex') : ENV_SECRET;
// Runtime-mutable so a change-password call takes effect without a restart.
// Legacy fallback to a strong PORTAL_SECRET is kept; a placeholder secret is
// never used as a password — the factory default applies, which forces a change.
let AUTH_PASS = process.env.PORTAL_PASS || (WEAK_SECRET ? DEFAULT_PASS : ENV_SECRET);

/** Returns true if the password is still the factory default. */
function isDefaultPassword() {
  return AUTH_PASS === DEFAULT_PASS;
}

/**
 * Update the in-process password (call after persisting to .env).
 * @param {string} newPass
 */
function setRuntimePassword(newPass) {
  AUTH_PASS = newPass;
}
const SESSION_TTL_DEFAULT = 8 * 3600;
const SESSION_TTL_MIN = 5 * 60;
const SESSION_TTL_MAX = 30 * 24 * 3600;

/**
 * Parse PORTAL_SESSION_TTL: whole seconds, clamped to [5 min, 30 days];
 * anything unparsable (or empty) means the 8 h default.
 * @param {unknown} raw
 * @returns {number}
 */
function parseSessionTtl(raw) {
  const s = String(raw ?? '').trim();
  if (!/^\d+$/.test(s)) return SESSION_TTL_DEFAULT;
  return Math.min(SESSION_TTL_MAX, Math.max(SESSION_TTL_MIN, Number(s)));
}
const SESSION_TTL_SECONDS = parseSessionTtl(process.env.PORTAL_SESSION_TTL);

/** @param {string} input @returns {string} base64url encoding */
function b64url(input) {
  return Buffer.from(input).toString('base64url');
}

/**
 * @param {string} payloadB64 encoded token payload
 * @returns {string} base64url HMAC-SHA256 of it under AUTH_SECRET
 */
function sign(payloadB64) {
  return crypto.createHmac('sha256', AUTH_SECRET).update(payloadB64).digest('base64url');
}

/**
 * Issue a signed session token for `username`, valid for
 * SESSION_TTL_SECONDS.
 * @param {string} username
 * @returns {string} `<payload>.<signature>`
 */
function createSessionToken(username) {
  const payload = {
    sub: username,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SECONDS,
  };
  const payloadB64 = b64url(JSON.stringify(payload));
  const sig = sign(payloadB64);
  return `${payloadB64}.${sig}`;
}

/**
 * Check a token's signature and expiry.
 * @param {string} token
 * @returns {{sub: string, exp: number} | null} the payload, or null if the
 *          token is missing, malformed, forged or expired
 */
function verifySessionToken(token) {
  if (!token || typeof token !== 'string') return null;
  const [payloadB64, sig] = token.split('.');
  if (!payloadB64 || !sig) return null;
  const expected = sign(payloadB64);
  // Timing-safe comparison prevents HMAC length/timing oracle attacks.
  const sigBuf      = Buffer.from(sig,      'base64url');
  const expectedBuf = Buffer.from(expected, 'base64url');
  if (sigBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(sigBuf, expectedBuf)) return null;

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload?.sub || !payload?.exp) return null;
    if (Number(payload.exp) < Math.floor(Date.now() / 1000)) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * Minimal Cookie header parser (values are URI-decoded).
 * @param {string} cookieHeader
 * @returns {Record<string, string>}
 */
function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    if (!key) continue;
    out[key] = decodeURIComponent(value);
  }
  return out;
}

/**
 * Extract the session token from a request: the `ps_session` cookie first,
 * then an `Authorization: Bearer <token>` header.
 * @param {import('express').Request} req
 * @returns {string} the token, or '' if none
 */
function readSessionToken(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  if (cookies.ps_session) return cookies.ps_session;
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  return '';
}

/**
 * @param {string} username
 * @param {string} password
 * @returns {boolean} true if both match the configured admin account
 *          (plain string comparison against the live password)
 */
function verifyCredentials(username, password) {
  return username === AUTH_USER && password === AUTH_PASS;
}

// AUTH_ENABLED / AUTH_PASS are getters so runtime changes are visible to
// callers that keep a reference to this object.
module.exports = {
  get AUTH_ENABLED() { return _authEnabled; },
  AUTH_USER,
  get AUTH_PASS() { return AUTH_PASS; },
  SESSION_TTL_SECONDS,
  parseSessionTtl,
  isDefaultPassword,
  setRuntimePassword,
  setRuntimeAuth,
  createSessionToken,
  verifySessionToken,
  readSessionToken,
  verifyCredentials,
};
