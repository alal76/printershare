'use strict';

/**
 * @module satellite/discovery
 * @description Finds printers on the satellite's own LAN and keeps track of
 * their current addresses, so a shared-back printer whose DHCP address
 * changes (routers without reservations) is still reachable.
 *
 * Sources (no npm dependencies):
 *   - `avahi-browse -rtpk _ipp._tcp` (parsable output) for IPP printers
 *     announced over mDNS: name, address, port, TXT (rp, ty, …);
 *   - `/proc/net/arp` for MAC → IPv4, used when a printer is pinned by MAC;
 *   - a short TCP "knock" on candidate addresses, which makes the kernel
 *     learn their MACs (ARP) when the table doesn't have them yet.
 *
 * Parsers are pure and unit-tested; the exec/read helpers accept injected
 * implementations for tests.
 */

const net = require('node:net');
const fs = require('node:fs');
const { execFile } = require('node:child_process');
const { normaliseMac } = require('./protocol');

/**
 * Undo avahi-browse's `\DDD` (decimal) escaping in parsable output.
 * @param {string} s
 * @returns {string}
 */
function unescapeAvahi(s) {
  return String(s).replace(/\\(\d{3})/g, (_, d) => String.fromCharCode(Number(d)));
}

/**
 * Parse the TXT column: `"k=v" "k2=v2"` → object (keys lower-cased).
 * @param {string} s
 * @returns {Record<string, string>}
 */
function parseTxt(s) {
  const out = {};
  const re = /"((?:[^"\\]|\\.)*)"/g;
  let m;
  while ((m = re.exec(String(s))) !== null) {
    const entry = unescapeAvahi(m[1]);
    const i = entry.indexOf('=');
    if (i > 0) out[entry.slice(0, i).toLowerCase()] = entry.slice(i + 1);
  }
  return out;
}

/**
 * Parse `avahi-browse -rtpk` output. Only resolved (`=`) lines are kept.
 * @param {string} text
 * @returns {Array<{ iface: string, family: 'IPv4'|'IPv6', name: string, type: string, host: string,
 *                   address: string, port: number, txt: Record<string, string> }>}
 */
function parseAvahiBrowse(text) {
  const out = [];
  for (const line of String(text).split('\n')) {
    if (!line.startsWith('=;')) continue;
    const f = line.split(';');
    if (f.length < 10) continue;
    const port = Number(f[8]);
    const address = f[7];
    if (!net.isIP(address) || !Number.isInteger(port) || port < 1 || port > 65535) continue;
    out.push({
      iface: f[1],
      family: f[2] === 'IPv6' ? 'IPv6' : 'IPv4',
      name: unescapeAvahi(f[3]),
      type: f[4],
      host: unescapeAvahi(f[6]),
      address,
      port,
      txt: parseTxt(f.slice(9).join(';')),
    });
  }
  return out;
}

/**
 * Parse /proc/net/arp into MAC → IPv4 (complete entries only).
 * @param {string} text
 * @returns {Map<string, string>}
 */
function parseArp(text) {
  const map = new Map();
  for (const line of String(text).split('\n').slice(1)) {
    const f = line.trim().split(/\s+/);
    if (f.length < 4 || !net.isIPv4(f[0]) || f[2] === '0x0') continue;
    const mac = normaliseMac(f[3]);
    if (mac) map.set(mac, f[0]);
  }
  return map;
}

/**
 * Keep real printers only: drop our own relay announcements (`ps=relay`)
 * and collapse IPv4/IPv6 duplicates of one instance (IPv4 preferred).
 * @param {ReturnType<typeof parseAvahiBrowse>} entries
 * @returns {ReturnType<typeof parseAvahiBrowse>}
 */
function localPrinters(entries) {
  const byName = new Map();
  for (const e of entries) {
    if (e.txt.ps === 'relay') continue;
    const cur = byName.get(e.name);
    if (!cur || (cur.family === 'IPv6' && e.family === 'IPv4')) byName.set(e.name, e);
  }
  return [...byName.values()];
}

/**
 * Run avahi-browse for one service type. Resolves [] if avahi is missing or times out.
 * @param {string} type e.g. "_ipp._tcp"
 * @param {{ exec?: typeof execFile, timeoutMs?: number }} [deps]
 * @returns {Promise<ReturnType<typeof parseAvahiBrowse>>}
 */
function browse(type, deps = {}) {
  const exec = deps.exec || execFile;
  if (!/^_[a-z0-9-]+\._tcp$/.test(type)) return Promise.resolve([]);
  return new Promise((resolve) => {
    exec('avahi-browse', ['-rtpk', type], { timeout: deps.timeoutMs || 8000, maxBuffer: 1 << 20 }, (err, stdout) => {
      resolve(err && !stdout ? [] : parseAvahiBrowse(String(stdout || '')));
    });
  });
}

/**
 * Read the kernel ARP table.
 * @param {{ readFile?: (p: string) => string }} [deps]
 * @returns {Map<string, string>} MAC → IPv4 (empty on error / non-Linux)
 */
function readArp(deps = {}) {
  try {
    return parseArp((deps.readFile || ((p) => fs.readFileSync(p, 'utf8')))('/proc/net/arp'));
  } catch {
    return new Map();
  }
}

/**
 * Open-and-close a TCP connection to each address (ignoring the result)
 * so the kernel resolves their MACs into the ARP table.
 * @param {string[]} addresses IPv4 addresses
 * @param {number} [port=631]
 * @param {number} [timeoutMs=800]
 * @returns {Promise<void>}
 */
function knock(addresses, port = 631, timeoutMs = 800) {
  return Promise.all(addresses.filter(a => net.isIPv4(a)).map(a => new Promise((resolve) => {
    const s = net.connect({ host: a, port, timeout: timeoutMs });
    const done = () => { s.destroy(); resolve(); };
    s.once('connect', done); s.once('error', done); s.once('timeout', done);
  }))).then(() => undefined);
}

/**
 * Pick the current address of a shared printer.
 * Priority: MAC (ARP table) → mDNS instance name → static host.
 * @param {{ mac?: string|null, mdns?: string|null, host?: string|null, port: number }} spec
 * @param {{ arp: Map<string, string>, printers: ReturnType<typeof parseAvahiBrowse> }} seen
 * @returns {{ host: string, port: number, via: 'mac'|'mdns'|'host' } | null}
 */
function resolvePrinter(spec, seen) {
  if (spec.mac && seen.arp.has(spec.mac)) return { host: seen.arp.get(spec.mac), port: spec.port, via: 'mac' };
  if (spec.mdns) {
    const e = seen.printers.find(p => p.name.toLowerCase() === spec.mdns.toLowerCase());
    if (e) return { host: e.address, port: e.port || spec.port, via: 'mdns' };
  }
  if (spec.host) return { host: spec.host, port: spec.port, via: 'host' };
  return null;
}

module.exports = {
  unescapeAvahi,
  parseTxt,
  parseAvahiBrowse,
  parseArp,
  localPrinters,
  browse,
  readArp,
  knock,
  resolvePrinter,
};
