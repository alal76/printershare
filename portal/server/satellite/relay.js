'use strict';

/**
 * @module satellite/relay
 * @description Fixed-target TCP relays (IPP 631, eSCL) for the satellite.
 *
 * A relay listens on one port and pipes every accepted connection to ONE
 * target chosen by the satellite itself (`resolveTarget`), never by the
 * client: there is no CONNECT, no Host-based routing and no way for a
 * client to pick a destination, so it cannot be used as an open proxy.
 * Two more guards apply per connection:
 *   - `allow(remoteAddress)`: source allow-list (LAN ranges for the
 *     main-site relays, the tailnet for shared-back printers);
 *   - `validateTarget(target)`: the resolved target must pass the relay's
 *     own target policy (e.g. "is the main host" or "is a private LAN
 *     address"), so a poisoned mDNS answer can't redirect traffic elsewhere.
 *
 * If connecting to the target fails, `onTargetError()` is awaited (the
 * satellite re-runs discovery, e.g. the printer got a new DHCP address)
 * and the connection is retried once against the freshly resolved target.
 */

const net = require('node:net');

/**
 * @typedef {{ host: string, port: number }} Target
 * @typedef {{ name: string, port: number, ok: boolean, active: number, connections: number,
 *             rejected: number, lastError: string, target: string }} RelayStats
 */

/**
 * Create (but don't start) a relay.
 * @param {object} o
 * @param {string} o.name label for logs/status
 * @param {number} o.port listen port
 * @param {string} [o.bind='0.0.0.0'] listen address ('::' for dual-stack)
 * @param {(addr: string) => boolean} o.allow source allow-list
 * @param {() => Target | null | Promise<Target | null>} o.resolveTarget current target
 * @param {(t: Target) => boolean} o.validateTarget target policy
 * @param {() => Promise<void> | void} [o.onTargetError] called before the single retry
 * @param {number} [o.maxConnections=64]
 * @param {number} [o.idleMs=600000] idle timeout per connection (scans/prints can be slow)
 * @param {number} [o.connectTimeoutMs=5000]
 * @param {{ info: Function, warn: Function }} [o.log]
 * @returns {{ start: () => Promise<void>, stop: () => Promise<void>, stats: () => RelayStats, server: net.Server }}
 */
function createRelay(o) {
  const log = o.log || { info() {}, warn() {} };
  const st = { active: 0, connections: 0, rejected: 0, lastError: '', ok: false, target: '' };
  const maxConn = o.maxConnections || 64;

  /** Connect to the current target (one retry after onTargetError). */
  async function connectUpstream(attempt = 0) {
    const t = await o.resolveTarget();
    if (!t || !o.validateTarget(t)) {
      throw new Error(t ? `target ${t.host}:${t.port} rejected by policy` : 'no target available');
    }
    st.target = `${t.host}:${t.port}`;
    try {
      return await new Promise((resolve, reject) => {
        const up = net.connect({ host: t.host, port: t.port });
        const timer = setTimeout(() => { up.destroy(); reject(new Error(`connect timeout ${st.target}`)); }, o.connectTimeoutMs || 5000);
        up.once('connect', () => { clearTimeout(timer); resolve(up); });
        up.once('error', (e) => { clearTimeout(timer); reject(e); });
      });
    } catch (err) {
      if (attempt === 0 && o.onTargetError) {
        await o.onTargetError();
        return connectUpstream(1);
      }
      throw err;
    }
  }

  const server = net.createServer((client) => {
    if (!o.allow(client.remoteAddress || '') || st.active >= maxConn) {
      st.rejected++;
      client.destroy();
      return;
    }
    st.active++;
    st.connections++;
    client.setTimeout(o.idleMs || 600_000, () => client.destroy());
    client.pause();
    let upstream = null;
    const close = () => {
      if (upstream) upstream.destroy();
      client.destroy();
    };
    client.once('close', () => { st.active--; if (upstream) upstream.destroy(); });
    client.on('error', close);
    connectUpstream().then((up) => {
      upstream = up;
      if (client.destroyed) { up.destroy(); return; }
      st.lastError = '';
      up.setTimeout(o.idleMs || 600_000, close);
      up.on('error', close);
      up.on('close', () => client.destroy());
      client.pipe(up);
      up.pipe(client);
      client.resume();
    }).catch((err) => {
      st.lastError = String(err && err.message || err).slice(0, 200);
      log.warn(`[relay ${o.name}] ${st.lastError}`);
      close();
    });
  });

  return {
    server,
    start: () => new Promise((resolve, reject) => {
      server.once('error', (e) => { st.ok = false; st.lastError = e.message; reject(e); });
      server.listen({ port: o.port, host: o.bind || '0.0.0.0' }, () => {
        st.ok = true;
        log.info(`[relay ${o.name}] listening on ${o.bind || '0.0.0.0'}:${o.port}`);
        resolve();
      });
    }),
    stop: () => new Promise((resolve) => { st.ok = false; server.close(() => resolve()); }),
    stats: () => {
      const a = server.address();
      return { name: o.name, port: a && typeof a === 'object' ? a.port : o.port, ...st };
    },
  };
}

module.exports = { createRelay };
