'use strict';

/**
 * @module lib/satellite-store
 * @description Main-site registry of satellites (see docs/satellite.md).
 *
 * Storage: `$PORTAL_DATA_DIR/satellites.json` (default /app/data), written
 * atomically with mode 0600. Secrets are never stored in clear:
 *   - pairing tokens: 32 random bytes (base64url), stored as SHA-256 hashes,
 *     single-use, valid for 15 minutes by default, at most 10 pending;
 *   - satellite secrets: 32 random bytes, handed to the satellite once at
 *     pairing, stored as SHA-256 hashes and compared in constant time.
 * (Plain SHA-256 is appropriate here: both are 256-bit random values, not
 * human passwords, so there is nothing to brute-force.)
 *
 * The store is created with an injectable file path and clock so the token
 * lifecycle can be unit-tested without waiting.
 */

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const P = require('../satellite/protocol');

const TOKEN_TTL_MS = 15 * 60 * 1000;
const MAX_PENDING_TOKENS = 10;
const MAX_SATELLITES = 50;
/** A satellite counts as online if it sent a heartbeat within this window. */
const ONLINE_WINDOW_MS = 3 * 30 * 1000;

/** @param {string} s @returns {string} hex SHA-256 */
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/**
 * Constant-time comparison of two hex digests.
 * @param {string} a
 * @param {string} b
 * @returns {boolean}
 */
function digestEqual(a, b) {
  const x = Buffer.from(String(a), 'hex');
  const y = Buffer.from(String(b), 'hex');
  return x.length === 32 && y.length === 32 && crypto.timingSafeEqual(x, y);
}

/** @returns {string} default store path (env read per call so tests can override) */
function defaultFile() {
  return path.join(process.env.PORTAL_DATA_DIR || '/app/data', 'satellites.json');
}

/**
 * Create a store bound to one JSON file.
 * @param {{ file?: string, now?: () => number }} [opts]
 */
function createStore(opts = {}) {
  const file = opts.file || defaultFile();
  const now = opts.now || Date.now;

  /** @returns {{ pairingTokens: any[], satellites: any[] }} */
  function load() {
    try {
      const d = JSON.parse(fs.readFileSync(file, 'utf8'));
      return {
        pairingTokens: Array.isArray(d.pairingTokens) ? d.pairingTokens : [],
        satellites: Array.isArray(d.satellites) ? d.satellites : [],
      };
    } catch {
      return { pairingTokens: [], satellites: [] };
    }
  }

  /** @param {{ pairingTokens: any[], satellites: any[] }} d */
  function save(d) {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(d, null, 2), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, file);
  }

  /** Drop expired tokens. @param {{ pairingTokens: any[] }} d */
  function purge(d) {
    d.pairingTokens = d.pairingTokens.filter(t => t.expiresAt > now());
  }

  /**
   * Public (secret-free) view of one satellite.
   * @param {any} s stored record
   */
  function view(s) {
    return {
      id: s.id,
      name: s.name,
      label: s.label || '',
      address: s.address,
      version: s.version || '',
      createdAt: new Date(s.createdAt).toISOString(),
      lastSeen: s.lastSeen ? new Date(s.lastSeen).toISOString() : null,
      online: Boolean(s.lastSeen && now() - s.lastSeen < ONLINE_WINDOW_MS),
      report: s.report || { announced: { printers: [], scanner: false }, shared: [], relays: [], discovered: [] },
      queues: s.queues || {},
    };
  }

  return {
    file,

    /**
     * Create a one-time pairing token.
     * @param {{ label?: string, ttlMs?: number }} [o]
     * @returns {{ token: string, expiresAt: string }} the clear token (shown once)
     */
    createPairingToken(o = {}) {
      const d = load();
      purge(d);
      const token = crypto.randomBytes(32).toString('base64url');
      const ttl = Math.min(Math.max(Number(o.ttlMs) || TOKEN_TTL_MS, 60_000), 24 * 3600_000);
      d.pairingTokens.push({ hash: sha256(token), label: P.cleanText(o.label), createdAt: now(), expiresAt: now() + ttl });
      d.pairingTokens = d.pairingTokens.slice(-MAX_PENDING_TOKENS);
      save(d);
      return { token, expiresAt: new Date(now() + ttl).toISOString() };
    },

    /** @returns {{ label: string, expiresAt: string }[]} pending tokens (no secrets) */
    pendingTokens() {
      const d = load();
      purge(d);
      return d.pairingTokens.map(t => ({ label: t.label || '', expiresAt: new Date(t.expiresAt).toISOString() }));
    },

    /**
     * Consume a pairing token: valid once, only before it expires.
     * @param {string} token
     * @returns {{ label: string } | null}
     */
    consumePairingToken(token) {
      if (!P.isValidToken(token)) return null;
      const d = load();
      const before = d.pairingTokens.length;
      purge(d);
      const h = sha256(token);
      const i = d.pairingTokens.findIndex(t => digestEqual(t.hash, h));
      if (i < 0) {
        if (d.pairingTokens.length !== before) save(d);
        return null;
      }
      const [t] = d.pairingTokens.splice(i, 1);
      save(d);
      return { label: t.label || '' };
    },

    /**
     * Register a newly paired satellite.
     * @param {{ name: string, label?: string, address: string, version?: string }} o
     * @returns {{ id: string, secret: string }} the clear secret (returned to the satellite once)
     * @throws {Error} when the registry is full
     */
    registerSatellite(o) {
      const d = load();
      if (d.satellites.length >= MAX_SATELLITES) throw new Error(`at most ${MAX_SATELLITES} satellites`);
      const id = `sat_${crypto.randomBytes(8).toString('hex')}`;
      const secret = crypto.randomBytes(32).toString('base64url');
      d.satellites.push({
        id, name: P.cleanText(o.name) || 'satellite', label: P.cleanText(o.label), address: String(o.address || ''),
        version: P.cleanText(o.version, 32), secretHash: sha256(secret), createdAt: now(), lastSeen: now(), report: null, queues: {},
      });
      save(d);
      return { id, secret };
    },

    /**
     * Check `<id>.<secret>` credentials.
     * @param {string} id
     * @param {string} secret
     * @returns {ReturnType<typeof view> | null}
     */
    authenticate(id, secret) {
      if (!P.isValidSatelliteId(id) || !P.isValidToken(secret)) return null;
      const s = load().satellites.find(x => x.id === id);
      // Compare against a dummy digest when unknown, so timing doesn't reveal ids.
      const ok = digestEqual(s ? s.secretHash : sha256('unknown'), sha256(secret));
      return s && ok ? view(s) : null;
    },

    /**
     * Store a validated heartbeat.
     * @param {string} id
     * @param {ReturnType<typeof P.validateHeartbeat>} report
     * @param {string} address observed tailnet source address
     * @returns {ReturnType<typeof view> | null}
     */
    recordHeartbeat(id, report, address) {
      const d = load();
      const s = d.satellites.find(x => x.id === id);
      if (!s) return null;
      s.lastSeen = now();
      s.version = report.version || s.version;
      s.report = report;
      if (address) s.address = address;
      save(d);
      return view(s);
    },

    /** @returns {ReturnType<typeof view>[]} */
    list() { return load().satellites.map(view); },

    /** @param {string} id @returns {ReturnType<typeof view> | null} */
    get(id) {
      const s = load().satellites.find(x => x.id === id);
      return s ? view(s) : null;
    },

    /** @param {string} id @returns {boolean} true if removed */
    remove(id) {
      const d = load();
      const n = d.satellites.length;
      d.satellites = d.satellites.filter(x => x.id !== id);
      if (d.satellites.length === n) return false;
      save(d);
      return true;
    },

    /**
     * Remember which CUPS queue was created for a shared-back printer.
     * @param {string} id satellite id
     * @param {string} printerId
     * @param {string} queue
     */
    setQueue(id, printerId, queue) {
      const d = load();
      const s = d.satellites.find(x => x.id === id);
      if (!s) return;
      s.queues = { ...(s.queues || {}), [printerId]: queue };
      save(d);
    },
  };
}

module.exports = { createStore, sha256, TOKEN_TTL_MS, ONLINE_WINDOW_MS, MAX_PENDING_TOKENS };
