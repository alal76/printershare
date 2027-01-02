'use strict';

/**
 * @module satellite/config
 * @description Reads and validates the satellite's environment
 * (/etc/printershare/satellite.env natively, compose env in Docker).
 * Fails fast with a list of problems instead of starting half-configured.
 *
 * | Variable | Default | Meaning |
 * |---|---|---|
 * | PRINTERSHARE_ROLE | — | must be `satellite` |
 * | SATELLITE_MAIN_HOST | — (required) | main site's Tailscale name or IP |
 * | SATELLITE_MAIN_PORT | 80 | main portal HTTP port (nginx) |
 * | SATELLITE_MAIN_SCHEME | http | `http` (WireGuard already encrypts) or `https` |
 * | SATELLITE_MAIN_IPP_PORT | 631 | main site's CUPS port |
 * | SATELLITE_PAIRING_TOKEN | — | one-time token from Sites → Add satellite (only needed until paired) |
 * | SATELLITE_NAME | host name | shown on the main Sites page |
 * | SATELLITE_SITE_LABEL | PrinterShare | suffix of announced names ("Office Laser @ <label>") |
 * | SATELLITE_IPP_PORT | 631 | LAN-side IPP relay port (0 = off) |
 * | SATELLITE_ESCL_PORT | 8090 | LAN-side eSCL relay port (0 = off) |
 * | SATELLITE_LAN_NETWORKS | private ranges | who may use the LAN-side relays |
 * | SATELLITE_TAILNET_NETWORKS | Tailscale ranges | who may use shared-back printer relays |
 * | SATELLITE_SHARED_PRINTERS | — | local printers to share back (see parseSharedPrinters) or `auto` |
 * | SATELLITE_SHARE_PORT_BASE | 8631 | first relay port for shared-back printers |
 * | SATELLITE_STATE_DIR | /var/lib/printershare-satellite | pairing state (0600) |
 * | SATELLITE_AVAHI_DIR | /etc/avahi/services | where service files are written |
 * | SATELLITE_STATUS_PORT | 8088 | status page / health API (0 = off) |
 * | SATELLITE_STATUS_BIND | 0.0.0.0 | status listen address |
 * | SATELLITE_DISCOVERY_SEC | 60 | LAN re-discovery interval |
 */

const os = require('node:os');
const P = require('./protocol');
const { PRIVATE_LAN_CIDRS, TAILNET_CIDRS, makeAllowList } = require('./net-allow');

/**
 * Parse SATELLITE_SHARED_PRINTERS. Entries are separated by `|` or new
 * lines; each entry is comma-separated key=value pairs:
 *   id=<queue-safe id> (required), relay=<port> (required),
 *   mac=<aa:bb:..> and/or mdns=<instance name> and/or host=<ip|name>,
 *   port=<printer IPP port, default 631>, rp=<resource path, default ipp/print>,
 *   name=<display name>.
 * Example: `id=Study_Laser,mac=aa:bb:cc:dd:ee:ff,relay=8631 | id=Den,mdns=HP ENVY 6000,relay=8632`
 * @param {string} raw
 * @returns {Array<{ id: string, name: string, mac: string|null, mdns: string|null, host: string|null,
 *                   port: number, rp: string, relay: number }>}
 * @throws {Error} describing the first bad entry
 */
function parseSharedPrinters(raw) {
  const out = [];
  for (const entry of String(raw || '').split(/[|\n]/).map(s => s.trim()).filter(Boolean)) {
    const kv = {};
    for (const part of entry.split(',')) {
      const i = part.indexOf('=');
      if (i <= 0) throw new Error(`shared printer "${entry.slice(0, 40)}": expected key=value`);
      kv[part.slice(0, i).trim().toLowerCase()] = part.slice(i + 1).trim();
    }
    if (!P.isValidId(kv.id)) throw new Error(`shared printer: invalid id "${String(kv.id).slice(0, 40)}"`);
    const relay = Number(kv.relay);
    const port = kv.port ? Number(kv.port) : 631;
    const rp = kv.rp ? kv.rp.replace(/^\//, '') : 'ipp/print';
    const mac = kv.mac ? P.normaliseMac(kv.mac) : null;
    if (kv.mac && !mac) throw new Error(`shared printer ${kv.id}: invalid mac`);
    const mdns = kv.mdns ? P.cleanText(kv.mdns) : null;
    const host = kv.host || null;
    if (host && !P.isValidHost(host)) throw new Error(`shared printer ${kv.id}: invalid host`);
    if (!mac && !mdns && !host) throw new Error(`shared printer ${kv.id}: needs mac=, mdns= or host=`);
    if (!P.isValidPort(relay)) throw new Error(`shared printer ${kv.id}: invalid relay port`);
    if (!P.isValidPort(port)) throw new Error(`shared printer ${kv.id}: invalid port`);
    if (!P.isValidResourcePath(rp)) throw new Error(`shared printer ${kv.id}: invalid rp`);
    out.push({ id: kv.id, name: P.cleanText(kv.name) || kv.id, mac, mdns, host, port, rp, relay });
  }
  return out;
}

/**
 * Build the validated satellite config.
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @returns {object} config (see table above), plus compiled allow-lists
 * @throws {Error} listing every problem found
 */
function loadConfig(env = process.env) {
  const problems = [];
  const int = (key, def) => {
    const v = env[key];
    if (v === undefined || v === '') return def;
    const n = Number(v);
    if (!Number.isInteger(n) || n < 0 || n > 65535) { problems.push(`${key} must be a port number (0-65535)`); return def; }
    return n;
  };
  if (String(env.PRINTERSHARE_ROLE || '').toLowerCase() !== 'satellite') problems.push('PRINTERSHARE_ROLE must be "satellite"');
  const mainHost = String(env.SATELLITE_MAIN_HOST || '').trim().replace(/\.$/, '');
  if (!P.isValidHost(mainHost)) problems.push('SATELLITE_MAIN_HOST must be the main site\'s Tailscale name or IP');
  const scheme = String(env.SATELLITE_MAIN_SCHEME || 'http').toLowerCase();
  if (!['http', 'https'].includes(scheme)) problems.push('SATELLITE_MAIN_SCHEME must be http or https');
  const token = String(env.SATELLITE_PAIRING_TOKEN || '').trim();
  if (token && !P.isValidToken(token)) problems.push('SATELLITE_PAIRING_TOKEN has an invalid format');

  let shared = [];
  let shareAuto = false;
  const rawShared = String(env.SATELLITE_SHARED_PRINTERS || '').trim();
  if (rawShared.toLowerCase() === 'auto') shareAuto = true;
  else {
    try { shared = parseSharedPrinters(rawShared); } catch (e) { problems.push(e.message); }
  }

  let lanAllow;
  let tailnetAllow;
  try { lanAllow = makeAllowList(env.SATELLITE_LAN_NETWORKS || PRIVATE_LAN_CIDRS); } catch (e) { problems.push(`SATELLITE_LAN_NETWORKS: ${e.message}`); }
  try { tailnetAllow = makeAllowList(env.SATELLITE_TAILNET_NETWORKS || TAILNET_CIDRS); } catch (e) { problems.push(`SATELLITE_TAILNET_NETWORKS: ${e.message}`); }

  const cfg = {
    mainHost,
    mainPort: int('SATELLITE_MAIN_PORT', 80) || 80,
    mainScheme: scheme,
    mainIppPort: int('SATELLITE_MAIN_IPP_PORT', 631) || 631,
    pairingToken: token || null,
    name: P.cleanText(env.SATELLITE_NAME || os.hostname()) || 'satellite',
    siteLabel: P.cleanText(env.SATELLITE_SITE_LABEL || 'PrinterShare', 30) || 'PrinterShare',
    ippPort: int('SATELLITE_IPP_PORT', 631),
    esclPort: int('SATELLITE_ESCL_PORT', 8090),
    statusPort: int('SATELLITE_STATUS_PORT', 8088),
    statusBind: String(env.SATELLITE_STATUS_BIND || '0.0.0.0'),
    sharePortBase: int('SATELLITE_SHARE_PORT_BASE', 8631) || 8631,
    shared,
    shareAuto,
    stateDir: String(env.SATELLITE_STATE_DIR || '/var/lib/printershare-satellite'),
    avahiDir: String(env.SATELLITE_AVAHI_DIR || '/etc/avahi/services'),
    discoverySec: Math.min(3600, Math.max(15, Number(env.SATELLITE_DISCOVERY_SEC) || 60)),
    lanAllow,
    tailnetAllow,
  };

  const ports = [cfg.ippPort, cfg.esclPort, cfg.statusPort, ...shared.map(s => s.relay)].filter(Boolean);
  const dup = ports.find((p, i) => ports.indexOf(p) !== i);
  if (dup) problems.push(`port ${dup} is used twice`);
  if (problems.length) throw new Error(`Invalid satellite configuration:\n  - ${problems.join('\n  - ')}`);
  return cfg;
}

module.exports = { loadConfig, parseSharedPrinters };
