'use strict';

/**
 * @module satellite/net-allow
 * @description Source-address allow-lists shared by the main portal's
 * satellite API and the satellite's relays. Dependency-free (node builtins
 * only) so the slim satellite image can use it.
 *
 * A list is a comma/space-separated string or array of CIDRs (IPv4 or
 * IPv6). IPv4-mapped IPv6 addresses (`::ffff:192.168.1.10`) are matched as
 * IPv4. Defaults:
 *   - TAILNET_CIDRS: Tailscale's CGNAT range and its IPv6 ULA prefix, plus
 *     loopback (for a reverse proxy / local testing).
 *   - PRIVATE_LAN_CIDRS: RFC 1918, link-local and IPv6 ULA/link-local, i.e.
 *     "clients on the satellite's own LAN".
 */

const net = require('node:net');

/** Tailscale address space + loopback. */
const TAILNET_CIDRS = Object.freeze(['100.64.0.0/10', 'fd7a:115c:a1e0::/48', '127.0.0.0/8', '::1/128']);

/** Private LAN ranges (who may use a satellite's LAN-side relays). */
const PRIVATE_LAN_CIDRS = Object.freeze([
  '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16',
  'fc00::/7', 'fe80::/10', '127.0.0.0/8', '::1/128',
]);

/**
 * Expand an IPv6 address into 8 16-bit groups.
 * @param {string} addr valid IPv6 text (zone id allowed, ignored)
 * @returns {number[]} 8 numbers
 */
function ipv6Groups(addr) {
  let a = addr.split('%')[0].toLowerCase();
  // Embedded IPv4 tail (e.g. ::ffff:1.2.3.4) → two hex groups.
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(a);
  if (v4) {
    const o = v4[1].split('.').map(Number);
    a = a.slice(0, -v4[1].length) + `${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
  }
  const [head, tail] = a.includes('::') ? a.split('::') : [a, null];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = tail === null ? [] : new Array(8 - h.length - t.length).fill('0');
  return [...h, ...fill, ...t].map(g => Number.parseInt(g || '0', 16));
}

/**
 * Normalise a socket/remote address: strips an IPv4-mapped prefix.
 * @param {string} addr
 * @returns {string}
 */
function normaliseAddress(addr) {
  const s = String(addr || '');
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(s);
  return m ? m[1] : s;
}

/**
 * Parse one CIDR into a matcher.
 * @param {string} cidr e.g. "100.64.0.0/10" or "fd7a:115c:a1e0::/48"
 * @returns {{ family: 4|6, test: (addr: string) => boolean }}
 * @throws {Error} when the CIDR is malformed
 */
function compileCidr(cidr) {
  const m = /^([0-9A-Fa-f:.]+)\/(\d{1,3})$/.exec(String(cidr).trim());
  if (!m) throw new Error(`invalid CIDR: ${String(cidr).slice(0, 60)}`);
  const base = m[1];
  const prefix = Number(m[2]);
  if (net.isIPv4(base)) {
    if (prefix > 32) throw new Error(`invalid IPv4 prefix: ${cidr}`);
    const toInt = (a) => a.split('.').reduce((acc, o) => ((acc << 8) >>> 0) + Number(o), 0) >>> 0;
    const mask = prefix === 0 ? 0 : (0xFFFFFFFF << (32 - prefix)) >>> 0;
    const netInt = (toInt(base) & mask) >>> 0;
    return { family: 4, test: (addr) => net.isIPv4(addr) && ((toInt(addr) & mask) >>> 0) === netInt };
  }
  if (net.isIPv6(base)) {
    if (prefix > 128) throw new Error(`invalid IPv6 prefix: ${cidr}`);
    const bg = ipv6Groups(base);
    return {
      family: 6,
      test: (addr) => {
        if (!net.isIPv6(addr.split('%')[0])) return false;
        const g = ipv6Groups(addr);
        let bits = prefix;
        for (let i = 0; i < 8 && bits > 0; i++) {
          const take = Math.min(16, bits);
          const mask = (0xFFFF << (16 - take)) & 0xFFFF;
          if ((g[i] & mask) !== (bg[i] & mask)) return false;
          bits -= take;
        }
        return true;
      },
    };
  }
  throw new Error(`invalid CIDR address: ${String(cidr).slice(0, 60)}`);
}

/**
 * Build an allow-list predicate.
 * @param {string | string[]} cidrs comma/space separated string or array
 * @returns {(addr: string) => boolean} true when `addr` is inside any CIDR
 * @throws {Error} on a malformed entry (fail closed at startup, not per request)
 */
function makeAllowList(cidrs) {
  const list = (Array.isArray(cidrs) ? cidrs : String(cidrs || '').split(/[\s,]+/))
    .map(s => String(s).trim()).filter(Boolean).map(compileCidr);
  return (addr) => {
    const a = normaliseAddress(addr);
    return list.some(c => c.test(a));
  };
}

module.exports = { TAILNET_CIDRS, PRIVATE_LAN_CIDRS, makeAllowList, normaliseAddress, compileCidr };
