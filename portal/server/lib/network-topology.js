// Beta test version v1.3.0
/**
 * network-topology — fixed addresses of the Docker compose network.
 *
 * docker-compose.yml pins `ps-network` to a subnet and gives the portal and
 * nginx containers fixed addresses, so that:
 *   - CUPS (host networking) can allow exactly the compose subnet instead of
 *     the whole 172.16.0.0/12 Docker range, and restrict its /admin pages to
 *     the portal and nginx containers (plus loopback);
 *   - Express trusts X-Forwarded-For only from nginx (and loopback for native
 *     installs), so the login rate limiter keys on the real client address.
 *
 * Environment (compose passes the same values to the portal container):
 *   PS_NETWORK_SUBNET  default 172.30.57.0/24
 *   PS_PORTAL_IP       default 172.30.57.10
 *   PS_NGINX_IP        default 172.30.57.11
 *   TRUST_PROXY        optional override: comma-separated addresses/CIDRs or
 *                      Express keywords (loopback, linklocal, uniquelocal)
 * Invalid values fall back to the defaults (never to "trust everything").
 */
'use strict';

const net = require('node:net');
const { parseCidr } = require('./security-config');

const DEFAULTS = Object.freeze({
  subnet:   '172.30.57.0/24',
  portalIp: '172.30.57.10',
  nginxIp:  '172.30.57.11',
});

const TRUST_KEYWORDS = new Set(['loopback', 'linklocal', 'uniquelocal']);

/** @param {unknown} v @param {string} fallback */
function ipOr(v, fallback) {
  const s = String(v ?? '').trim();
  return net.isIP(s) ? s : fallback;
}

/**
 * Docker compose network addresses, validated.
 * @param {Record<string, string | undefined>} [env]
 * @returns {{ subnet: string, portalIp: string, nginxIp: string }}
 */
function dockerTopology(env = process.env) {
  const c = parseCidr(String(env.PS_NETWORK_SUBNET ?? ''));
  return {
    subnet:   c.ok ? c.cidr : DEFAULTS.subnet,
    portalIp: ipOr(env.PS_PORTAL_IP, DEFAULTS.portalIp),
    nginxIp:  ipOr(env.PS_NGINX_IP, DEFAULTS.nginxIp),
  };
}

/**
 * Value for Express `trust proxy`: loopback (native nginx) plus the compose
 * nginx address, or the validated TRUST_PROXY override. Never `true`.
 * @param {Record<string, string | undefined>} [env]
 * @returns {string[]}
 */
function trustProxyList(env = process.env) {
  const override = String(env.TRUST_PROXY ?? '').split(',').map(s => s.trim()).filter(Boolean)
    .filter(s => TRUST_KEYWORDS.has(s) || net.isIP(s) || parseCidr(s).ok);
  if (override.length) return override;
  return ['loopback', dockerTopology(env).nginxIp];
}

module.exports = { DEFAULTS, dockerTopology, trustProxyList };
