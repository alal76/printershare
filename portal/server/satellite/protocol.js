'use strict';

/**
 * @module satellite/protocol
 * @description Validators and constants for the satellite <-> main protocol,
 * shared by both sides (dependency-free). Every value that crosses the
 * tailnet is checked here: names, hosts, ports, IPP resource paths, MAC
 * addresses and the heartbeat/config documents. Invalid input throws (the
 * main answers 400) or is dropped, never passed on to a shell, a config
 * file or a CUPS queue unchecked.
 *
 * Wire format (JSON over HTTP on the tailnet):
 *   POST /api/v1/satellite/pair       { token, name, version }        → { id, secret, heartbeatSec }
 *   POST /api/v1/satellite/heartbeat  Authorization: Bearer <id>.<secret>
 *                                     { version, announced, shared, relays, discovered }
 *                                     → { config: { printers, scanner, heartbeatSec, printAuth, ipps } }
 */

const net = require('node:net');

const PROTOCOL_VERSION = 1;
const MAX_LIST = 32;

/** Queue / printer ids: CUPS-safe. */
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/;
/** Host names (RFC 1123 labels, optional trailing dot). */
const HOSTNAME_RE = /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*\.?$/;
/** IPP resource path without leading slash: printers/x, ipp/print, ipp/print/2 … */
const RP_RE = /^[A-Za-z0-9][A-Za-z0-9_.\-/]{0,127}$/;
const MAC_RE = /^[0-9a-f]{2}(?::[0-9a-f]{2}){5}$/;
/** Pairing token / secret alphabet (base64url). */
const TOKEN_RE = /^[A-Za-z0-9_-]{32,128}$/;
const SAT_ID_RE = /^sat_[a-f0-9]{16}$/;

/**
 * Free text shown in the UI or mDNS names: printable, no control chars, capped.
 * @param {unknown} v
 * @param {number} [max=63]
 * @returns {string} trimmed text ('' for non-strings)
 */
function cleanText(v, max = 63) {
  if (typeof v !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return v.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, max);
}

/** @param {unknown} v @returns {boolean} valid queue/printer id */
const isValidId = (v) => typeof v === 'string' && ID_RE.test(v);
/** @param {unknown} v @returns {boolean} valid TCP port 1..65535 */
const isValidPort = (v) => Number.isInteger(v) && v >= 1 && v <= 65535;
/** @param {unknown} v @returns {boolean} host name or IP literal */
const isValidHost = (v) => typeof v === 'string' && (net.isIP(v) !== 0 || HOSTNAME_RE.test(v));
/** @param {unknown} v @returns {boolean} IPP resource path, no `..` segments */
const isValidResourcePath = (v) => typeof v === 'string' && RP_RE.test(v) && !v.split('/').includes('..');
/** @param {unknown} v @returns {boolean} pairing token / secret format */
const isValidToken = (v) => typeof v === 'string' && TOKEN_RE.test(v);
/** @param {unknown} v @returns {boolean} satellite id format */
const isValidSatelliteId = (v) => typeof v === 'string' && SAT_ID_RE.test(v);

/**
 * Normalise a MAC address (any of `aa:bb..`, `AA-BB-..`, `aabb.ccdd.eeff`).
 * @param {unknown} v
 * @returns {string | null} lower-case colon form, or null if invalid
 */
function normaliseMac(v) {
  if (typeof v !== 'string') return null;
  const hex = v.toLowerCase().replace(/[^0-9a-f]/g, '');
  if (hex.length !== 12) return null;
  const mac = hex.match(/.{2}/g).join(':');
  return MAC_RE.test(mac) && mac !== '00:00:00:00:00:00' ? mac : null;
}

/**
 * Parse `Authorization: Bearer <id>.<secret>`.
 * @param {string | undefined} header
 * @returns {{ id: string, secret: string } | null}
 */
function parseBearer(header) {
  const m = /^Bearer ([^.\s]+)\.(\S+)$/.exec(String(header || ''));
  if (!m || !isValidSatelliteId(m[1]) || !isValidToken(m[2])) return null;
  return { id: m[1], secret: m[2] };
}

/**
 * Validate a pairing request body.
 * @param {unknown} body
 * @returns {{ token: string, name: string, version: string }}
 * @throws {Error} on invalid input
 */
function validatePairRequest(body) {
  const b = body && typeof body === 'object' ? body : {};
  if (!isValidToken(b.token)) throw new Error('invalid pairing token format');
  const name = cleanText(b.name, 63);
  if (!name) throw new Error('name is required');
  return { token: b.token, name, version: cleanText(b.version, 32) };
}

/**
 * Validate one printer the satellite shares back to the main site.
 * @param {unknown} p
 * @returns {{ id: string, name: string, model: string, rp: string, relayPort: number, online: boolean, address: string | null }}
 * @throws {Error} on invalid input
 */
function validateSharedPrinter(p) {
  const o = p && typeof p === 'object' ? p : {};
  if (!isValidId(o.id)) throw new Error('shared printer: invalid id');
  if (!isValidResourcePath(o.rp)) throw new Error(`shared printer ${o.id}: invalid resource path`);
  if (!isValidPort(o.relayPort)) throw new Error(`shared printer ${o.id}: invalid relay port`);
  const address = typeof o.address === 'string' && net.isIP(o.address) ? o.address : null;
  return {
    id: o.id,
    name: cleanText(o.name) || o.id,
    model: cleanText(o.model, 127),
    rp: o.rp,
    relayPort: o.relayPort,
    online: o.online === true,
    address,
  };
}

/**
 * Validate a heartbeat body. Lists are capped at MAX_LIST entries; invalid
 * shared printers reject the whole heartbeat (so the admin sees an error
 * rather than a silently missing printer).
 * @param {unknown} body
 * @returns {{ version: string, announced: { printers: string[], scanner: boolean },
 *            shared: ReturnType<typeof validateSharedPrinter>[],
 *            relays: { name: string, port: number, ok: boolean, connections: number, lastError: string }[],
 *            discovered: { name: string, address: string | null, model: string }[] }}
 * @throws {Error} on invalid input
 */
function validateHeartbeat(body) {
  const b = body && typeof body === 'object' ? body : {};
  const arr = (v, what) => {
    if (v === undefined) return [];
    if (!Array.isArray(v)) throw new Error(`${what} must be an array`);
    if (v.length > MAX_LIST) throw new Error(`${what}: at most ${MAX_LIST} entries`);
    return v;
  };
  const ann = b.announced && typeof b.announced === 'object' ? b.announced : {};
  return {
    version: cleanText(b.version, 32),
    announced: {
      printers: arr(ann.printers, 'announced.printers').filter(isValidId),
      scanner: ann.scanner === true,
    },
    shared: arr(b.shared, 'shared').map(validateSharedPrinter),
    relays: arr(b.relays, 'relays').map((r) => ({
      name: cleanText(r && r.name, 63),
      port: isValidPort(r && r.port) ? r.port : 0,
      ok: Boolean(r && r.ok),
      connections: Number.isInteger(r && r.connections) && r.connections >= 0 ? r.connections : 0,
      lastError: cleanText(r && r.lastError, 200),
    })),
    discovered: arr(b.discovered, 'discovered').map((d) => ({
      name: cleanText(d && d.name),
      address: d && typeof d.address === 'string' && net.isIP(d.address) ? d.address : null,
      model: cleanText(d && d.model, 127),
    })).filter(d => d.name),
  };
}

/**
 * Validate the config document the main returns to a satellite: which
 * printers/scanner to announce. Drops invalid entries (the satellite must
 * never write unchecked values into avahi service files).
 * @param {unknown} cfg
 * @returns {{ printers: { queue: string, name: string, model: string, color: boolean, duplex: boolean }[],
 *            scanner: { name: string, model: string, port: number } | null, heartbeatSec: number,
 *            printAuth: boolean, ipps: boolean }}
 */
function validateConfig(cfg) {
  const c = cfg && typeof cfg === 'object' ? cfg : {};
  const printers = (Array.isArray(c.printers) ? c.printers : []).slice(0, MAX_LIST)
    .filter(p => p && isValidId(p.queue))
    .map(p => ({
      queue: p.queue,
      name: cleanText(p.name) || p.queue,
      model: cleanText(p.model, 127),
      color: p.color !== false,
      duplex: p.duplex === true,
    }));
  const s = c.scanner && typeof c.scanner === 'object' ? c.scanner : null;
  const scanner = s && isValidPort(s.port)
    ? { name: cleanText(s.name) || 'Scanner', model: cleanText(s.model, 127), port: s.port }
    : null;
  const hb = Number.isInteger(c.heartbeatSec) && c.heartbeatSec >= 10 && c.heartbeatSec <= 3600 ? c.heartbeatSec : 30;
  return { printers, scanner, heartbeatSec: hb, printAuth: c.printAuth === true, ipps: c.ipps === true };
}

module.exports = {
  PROTOCOL_VERSION,
  MAX_LIST,
  cleanText,
  isValidId,
  isValidPort,
  isValidHost,
  isValidResourcePath,
  isValidToken,
  isValidSatelliteId,
  normaliseMac,
  parseBearer,
  validatePairRequest,
  validateSharedPrinter,
  validateHeartbeat,
  validateConfig,
};
