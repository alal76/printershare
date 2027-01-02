'use strict';

/**
 * @module routes/satellites
 * @description Satellite sites (docs/satellite.md): two routers.
 *
 * Admin API, mounted at /api/v1/satellites (normal portal session auth):
 *   GET    /                                   satellites, pending tokens, pairing hints
 *   POST   /pairing-tokens        { label? }   one-time pairing token (shown once, 15 min)
 *   DELETE /:id                                forget a satellite (its secret stops working)
 *   POST   /:id/printers/:printerId/queue { queue? }
 *                                              CUPS queue on the main site pointing at the
 *                                              satellite's relay for a shared-back printer
 *
 * Satellite API, mounted at /api/v1/satellite (NOT session-gated; app.js
 * exempts it). Guards, in order, on every request:
 *   1. source address must be in SATELLITE_ALLOWED_NETWORKS (default: the
 *      Tailscale ranges + loopback) → 403 otherwise;
 *   2. per-IP rate limit (pair: 10/min, heartbeat: 120/min) → 429;
 *   3. strict body validation (satellite/protocol) → 400;
 *   4. pair: one-time token (hashed, expiring) → 401; heartbeat:
 *      `Authorization: Bearer <id>.<secret>` checked in constant time → 401.
 *   POST /pair       { token, name, version }  → { id, secret, heartbeatSec }
 *   POST /heartbeat  { version, announced, shared, relays, discovered } → { config }
 */

const express = require('express');
const net = require('node:net');
const P = require('../satellite/protocol');
const { TAILNET_CIDRS, makeAllowList, normaliseAddress } = require('../satellite/net-allow');
const { createStore } = require('../lib/satellite-store');
const { isValidQueueName } = require('../lib/setup-scripts');
const { makeLogger } = require('../lib/logger');

const log = makeLogger('satellite');
const HEARTBEAT_SEC = 30;

/**
 * Fixed-window per-key rate limiter.
 * @param {number} max requests per window
 * @param {number} windowMs
 * @param {() => number} [now]
 * @returns {(key: string) => boolean} true when the request is over the limit
 */
function makeRateLimiter(max, windowMs, now = Date.now) {
  const hits = new Map();
  return (key) => {
    const t = now();
    const e = hits.get(key);
    if (!e || t - e.start >= windowMs) {
      if (hits.size > 10_000) hits.clear();
      hits.set(key, { start: t, n: 1 });
      return false;
    }
    e.n++;
    return e.n > max;
  };
}

/**
 * Build the config a satellite should apply (what to announce).
 * @param {{ listQueues: () => any[], listScanners: () => Promise<any[]> }} deps
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<object>} raw config (validated again on the satellite)
 */
async function buildSatelliteConfig(deps, env) {
  const queues = (deps.listQueues() || []).filter(q => q.shared !== false && isValidQueueName(q.name));
  const esclPort = Number(env.PRINTERSHARE_ESCL_PORT || 0);
  let scanner = null;
  if (Number.isInteger(esclPort) && esclPort > 0 && esclPort <= 65535) {
    const scanners = await deps.listScanners().catch(() => []);
    const s = scanners[0];
    scanner = { name: s ? P.cleanText(`${s.vendor || ''} ${s.model || ''}`) || 'Scanner' : 'Scanner', model: s ? P.cleanText(s.model || '') : '', port: esclPort };
  }
  return {
    printers: queues.slice(0, P.MAX_LIST).map(q => ({
      queue: q.name,
      name: P.cleanText(q.info) || q.name,
      model: P.cleanText(q.makeModel || '', 127),
      color: !/\b(mono|monochrome|b\/w)\b/i.test(q.makeModel || ''),
      duplex: /\bduplex\b/i.test(q.makeModel || ''),
    })),
    scanner,
    heartbeatSec: HEARTBEAT_SEC,
    printAuth: String(env.GUEST_PRINTING || '').toLowerCase() !== 'true',
    ipps: String(env.SATELLITE_ANNOUNCE_IPPS || '').toLowerCase() === 'true',
  };
}

/**
 * Create both routers.
 * @param {object} [deps] injectable for tests
 * @param {ReturnType<typeof createStore>} [deps.store]
 * @param {() => any[]} [deps.listQueues]
 * @param {() => Promise<any[]>} [deps.listScanners]
 * @param {(args: string[]) => void} [deps.lpadmin] runs `lpadmin <args>` (throws on failure)
 * @param {() => { hostname: string } | null} [deps.mainHost] Tailscale name of this site
 * @param {NodeJS.ProcessEnv} [deps.env]
 * @param {() => number} [deps.now]
 * @returns {{ admin: import('express').Router, agent: import('express').Router }}
 */
function createSatelliteRouters(deps = {}) {
  const env = deps.env || process.env;
  const getStore = () => deps.store || (deps.store = createStore());
  const listQueues = deps.listQueues || (() => require('./setup').listCupsQueues());
  const listScanners = deps.listScanners || (() => require('./setup').listScanners());
  const lpadmin = deps.lpadmin || ((args) => require('../lib/deployment').runCupsSync(['lpadmin', ...args], 30_000));
  const mainHost = deps.mainHost || (() => {
    try {
      const { tailscaleClientHost } = require('../lib/tailscale');
      const { parseHost } = require('../lib/setup-scripts');
      return tailscaleClientHost({ configured: env.PRINTERSHARE_TAILSCALE_HOST, status: require('./health').tailscaleStatus(), parseHost });
    } catch { return null; }
  });
  let allowed;
  try {
    allowed = makeAllowList(env.SATELLITE_ALLOWED_NETWORKS || TAILNET_CIDRS);
  } catch (e) {
    log.error(`SATELLITE_ALLOWED_NETWORKS is invalid (${e.message}); using the Tailscale ranges only`);
    allowed = makeAllowList(TAILNET_CIDRS);
  }
  const pairLimit = makeRateLimiter(10, 60_000, deps.now);
  const beatLimit = makeRateLimiter(120, 60_000, deps.now);

  // ── Satellite-facing API ──────────────────────────────────────────────
  const agent = express.Router();
  agent.use((req, res, next) => {
    const ip = normaliseAddress(req.ip || req.socket.remoteAddress || '');
    if (!allowed(ip)) {
      log.warn(`satellite API refused from ${ip} (not in SATELLITE_ALLOWED_NETWORKS)`);
      return res.status(403).json({ error: 'satellite API is only reachable over the tailnet' });
    }
    req.satelliteIp = ip;
    return next();
  });

  agent.post('/pair', (req, res) => {
    if (pairLimit(req.satelliteIp)) return res.status(429).json({ error: 'too many pairing attempts' });
    let body;
    try { body = P.validatePairRequest(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
    const store = getStore();
    const tok = store.consumePairingToken(body.token);
    if (!tok) {
      log.warn(`pairing with an invalid or expired token from ${req.satelliteIp}`);
      return res.status(401).json({ error: 'invalid or expired pairing token' });
    }
    try {
      const { id, secret } = store.registerSatellite({ name: body.name, label: tok.label, address: req.satelliteIp, version: body.version });
      log.info(`satellite ${id} (${body.name}) paired from ${req.satelliteIp}`);
      return res.json({ id, secret, heartbeatSec: HEARTBEAT_SEC });
    } catch (e) {
      return res.status(409).json({ error: e.message });
    }
  });

  agent.post('/heartbeat', async (req, res) => {
    if (beatLimit(req.satelliteIp)) return res.status(429).json({ error: 'too many requests' });
    const cred = P.parseBearer(req.get('authorization'));
    const sat = cred && getStore().authenticate(cred.id, cred.secret);
    if (!sat) return res.status(401).json({ error: 'invalid satellite credentials' });
    let report;
    try { report = P.validateHeartbeat(req.body); } catch (e) { return res.status(400).json({ error: e.message }); }
    getStore().recordHeartbeat(sat.id, report, req.satelliteIp);
    try {
      return res.json({ config: await buildSatelliteConfig({ listQueues, listScanners }, env) });
    } catch (e) {
      return res.status(500).json({ error: String(e.message || e).slice(0, 200) });
    }
  });

  // ── Admin API (session-gated by app.js) ───────────────────────────────
  const admin = express.Router();

  admin.get('/', (_req, res) => {
    const host = mainHost();
    res.json({
      satellites: getStore().list(),
      pendingTokens: getStore().pendingTokens(),
      mainHost: host ? host.hostname : null,
      escl: Number(env.PRINTERSHARE_ESCL_PORT || 0) > 0,
    });
  });

  admin.post('/pairing-tokens', (req, res) => {
    const label = P.cleanText(req.body && req.body.label);
    const { token, expiresAt } = getStore().createPairingToken({ label });
    const host = mainHost();
    res.status(201).json({
      token,
      expiresAt,
      mainHost: host ? host.hostname : null,
      env: `PRINTERSHARE_ROLE=satellite\nSATELLITE_MAIN_HOST=${host ? host.hostname : '<main-tailscale-name>'}\nSATELLITE_PAIRING_TOKEN=${token}\n`,
    });
  });

  admin.delete('/:id', (req, res) => {
    if (!P.isValidSatelliteId(req.params.id)) return res.status(400).json({ error: 'invalid satellite id' });
    return getStore().remove(req.params.id) ? res.json({ ok: true }) : res.status(404).json({ error: 'not found' });
  });

  admin.post('/:id/printers/:printerId/queue', (req, res) => {
    const { id, printerId } = req.params;
    if (!P.isValidSatelliteId(id) || !P.isValidId(printerId)) return res.status(400).json({ error: 'invalid id' });
    const sat = getStore().get(id);
    if (!sat) return res.status(404).json({ error: 'satellite not found' });
    const printer = (sat.report.shared || []).find(p => p.id === printerId);
    if (!printer) return res.status(404).json({ error: 'printer not shared by this satellite' });
    const queue = (req.body && req.body.queue) || `${printerId}`;
    if (!isValidQueueName(queue)) return res.status(400).json({ error: 'invalid queue name' });
    if (!net.isIP(sat.address)) return res.status(409).json({ error: 'satellite address unknown; wait for a heartbeat' });
    const host = net.isIPv6(sat.address) ? `[${sat.address}]` : sat.address;
    const uri = `ipp://${host}:${printer.relayPort}/${printer.rp}`;
    try {
      lpadmin(['-p', queue, '-E', '-v', uri, '-m', 'everywhere', '-D', `${printer.name} (${sat.name})`, '-L', sat.name]);
    } catch (e) {
      return res.status(502).json({ error: `lpadmin failed: ${String(e.message || e).slice(0, 300)}` });
    }
    getStore().setQueue(id, printerId, queue);
    log.info(`queue ${queue} → ${uri} (satellite ${id})`);
    return res.status(201).json({ queue, uri });
  });

  return { admin, agent };
}

const defaults = createSatelliteRouters();
module.exports = defaults;
module.exports.createSatelliteRouters = createSatelliteRouters;
module.exports.buildSatelliteConfig = buildSatelliteConfig;
module.exports.makeRateLimiter = makeRateLimiter;
