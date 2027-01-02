'use strict';

/**
 * @module satellite/index
 * @description Entry point of the PrinterShare **satellite** role
 * (`PRINTERSHARE_ROLE=satellite`): a small always-on box at a second site,
 * on the same tailnet as the main PrinterShare. It needs no CUPS/SANE and
 * uses node builtins only (fits a Pi Zero 2 W).
 *
 * What it does:
 *   1. Pairs with the main portal once (one-time token → per-satellite secret).
 *   2. Heartbeats every ~30 s: reports relays, announcements and shared
 *      printers; receives the list of main-site printers/scanner to announce.
 *   3. Announces them on its LAN via avahi service files (_ipp/_ipps with
 *      AirPrint TXT, _uscan for eSCL) pointing at itself.
 *   4. Relays IPP (631) and eSCL to the main site over Tailscale (fixed
 *      targets only, LAN sources only).
 *   5. Shares its own LAN printers back: each gets a relay port reachable
 *      from the tailnet; targets are re-resolved by MAC / mDNS name when the
 *      printer's DHCP address changes.
 *   6. Serves a status page + /healthz.
 *
 * Usage:
 *   node server/satellite/index.js              run the satellite
 *   node server/satellite/index.js healthcheck  exit 0 if /healthz is OK
 */

const http = require('node:http');
const P = require('./protocol');
const { loadConfig } = require('./config');
const { readState, writeState } = require('./state');
const { callMain } = require('./client');
const { createRelay } = require('./relay');
const { createStatusServer } = require('./status-server');
const D = require('./discovery');
const M = require('./mdns');
const { makeAllowList } = require('./net-allow');

const VERSION = '1.3.0';

/** Private, non-loopback LAN targets a shared-back relay may connect to. */
const LAN_TARGETS = makeAllowList(['10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', 'fc00::/7', 'fe80::/10']);

const log = {
  info: (m) => console.log(`${new Date().toISOString()} INFO  ${m}`),
  warn: (m) => console.warn(`${new Date().toISOString()} WARN  ${m}`),
};

/**
 * Turn an mDNS instance name into a queue-safe id for auto-shared printers.
 * @param {string} name
 * @returns {string}
 */
function idFromName(name) {
  const id = String(name).replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^[^A-Za-z0-9]+/, '').slice(0, 63);
  return P.isValidId(id) ? id : 'printer';
}

class Satellite {
  /**
   * @param {ReturnType<typeof loadConfig>} cfg
   * @param {{ callMain?: typeof callMain, browse?: typeof D.browse, readArp?: typeof D.readArp,
   *           knock?: typeof D.knock, syncServiceDir?: typeof M.syncServiceDir }} [deps] injectable for tests
   */
  constructor(cfg, deps = {}) {
    this.cfg = cfg;
    this.deps = { callMain, browse: D.browse, readArp: D.readArp, knock: D.knock, syncServiceDir: M.syncServiceDir, ...deps };
    this.state = readState(cfg.stateDir);
    this.config = P.validateConfig({});
    this.seen = { arp: new Map(), printers: [] };
    this.relays = new Map();
    this.lastHeartbeat = null;
    this.lastError = '';
    this.timers = [];
  }

  /** @returns {boolean} true once a secret has been obtained */
  get paired() { return Boolean(this.state.id && this.state.secret); }

  /**
   * Printers shared back: configured ones, or (SATELLITE_SHARED_PRINTERS=auto)
   * every discovered IPP printer with a persisted relay port.
   * @returns {ReturnType<import('./config').parseSharedPrinters>}
   */
  sharedSpecs() {
    if (!this.cfg.shareAuto) return this.cfg.shared;
    const used = new Set([this.cfg.ippPort, this.cfg.esclPort, this.cfg.statusPort, ...Object.values(this.state.sharePorts)]);
    let changed = false;
    const specs = D.localPrinters(this.seen.printers).slice(0, P.MAX_LIST).map((p) => {
      const key = `mdns:${p.name}`;
      if (!this.state.sharePorts[key]) {
        let port = this.cfg.sharePortBase;
        while (used.has(port)) port++;
        used.add(port);
        this.state.sharePorts[key] = port;
        changed = true;
      }
      return { id: idFromName(p.name), name: p.name, mac: null, mdns: p.name, host: null,
        port: p.port, rp: (p.txt.rp || 'ipp/print').replace(/^\//, ''), relay: this.state.sharePorts[key] };
    });
    if (changed) writeState(this.cfg.stateDir, this.state);
    return specs.filter(s => P.isValidResourcePath(s.rp));
  }

  /** Re-scan the LAN (mDNS + ARP); knock on candidates if a MAC is still unknown. */
  async discover() {
    const entries = await this.deps.browse('_ipp._tcp');
    let arp = this.deps.readArp();
    const needMac = this.sharedSpecs().some(s => s.mac && !arp.has(s.mac));
    if (needMac && entries.length) {
      await this.deps.knock(entries.map(e => e.address));
      arp = this.deps.readArp();
    }
    this.seen = { arp, printers: entries };
  }

  /** Pair with the main site using the one-time token (no-op when already paired). */
  async pair() {
    if (this.paired) return;
    if (!this.cfg.pairingToken) {
      this.lastError = 'not paired: set SATELLITE_PAIRING_TOKEN (Sites → Add satellite on the main portal)';
      return;
    }
    const r = await this.deps.callMain(this.cfg, 'POST', '/api/v1/satellite/pair',
      { token: this.cfg.pairingToken, name: this.cfg.name, version: VERSION });
    if (r.status !== 200 || !r.body || !P.isValidSatelliteId(r.body.id) || !P.isValidToken(r.body.secret)) {
      this.lastError = `pairing failed (HTTP ${r.status}${r.body && r.body.error ? `: ${P.cleanText(r.body.error, 120)}` : ''})`;
      return;
    }
    this.state = { ...this.state, id: r.body.id, secret: r.body.secret, pairedAt: new Date().toISOString() };
    writeState(this.cfg.stateDir, this.state);
    this.lastError = '';
    log.info(`paired with ${this.cfg.mainHost} as ${r.body.id}; the pairing token is no longer needed`);
  }

  /** @returns {object} heartbeat body (validated shape, see protocol.validateHeartbeat) */
  heartbeatBody() {
    return {
      version: VERSION,
      announced: { printers: this.config.printers.map(p => p.queue), scanner: Boolean(this.config.scanner && this.cfg.esclPort) },
      shared: this.sharedStatus().map(s => ({ id: s.id, name: s.name, model: s.model, rp: s.rp, relayPort: s.relayPort, online: Boolean(s.address), address: s.address })),
      relays: [...this.relays.values()].map(r => r.stats()).map(s => ({ name: s.name, port: s.port, ok: s.ok, connections: s.connections, lastError: s.lastError })),
      discovered: D.localPrinters(this.seen.printers).slice(0, P.MAX_LIST).map(p => ({ name: p.name, address: p.address, model: p.txt.ty || '' })),
    };
  }

  /** Send a heartbeat, apply the returned config. */
  async heartbeat() {
    if (!this.paired) { await this.pair(); if (!this.paired) return; }
    const r = await this.deps.callMain(this.cfg, 'POST', '/api/v1/satellite/heartbeat', this.heartbeatBody(), `${this.state.id}.${this.state.secret}`);
    if (r.status === 401) {
      this.lastError = 'the main site rejected our credentials (satellite removed there?). Re-pair with a new token.';
      return;
    }
    if (r.status !== 200 || !r.body) { this.lastError = `heartbeat failed (HTTP ${r.status})`; return; }
    this.lastHeartbeat = new Date().toISOString();
    this.lastError = '';
    this.applyConfig(P.validateConfig(r.body.config));
  }

  /**
   * Apply a validated config: rewrite avahi files, start/stop the eSCL relay.
   * @param {ReturnType<typeof P.validateConfig>} config
   */
  applyConfig(config) {
    this.config = config;
    const files = M.renderAll(config, { ippPort: this.cfg.ippPort, esclPort: this.cfg.esclPort, site: this.cfg.siteLabel });
    if (!this.cfg.ippPort) for (const k of [...files.keys()]) if (k.includes('-ipp-')) files.delete(k);
    try {
      const r = this.deps.syncServiceDir(this.cfg.avahiDir, files);
      if (r.written.length || r.removed.length) log.info(`mDNS: wrote ${r.written.length}, removed ${r.removed.length} service file(s)`);
    } catch (e) {
      this.lastError = `cannot write ${this.cfg.avahiDir}: ${e.message}`;
    }
    const want = Boolean(config.scanner && this.cfg.esclPort);
    if (want && !this.relays.has('escl')) this.startMainRelay('escl', this.cfg.esclPort, () => this.config.scanner && this.config.scanner.port);
    if (!want && this.relays.has('escl')) { this.relays.get('escl').stop(); this.relays.delete('escl'); }
  }

  /**
   * Start a LAN → main-site relay with a fixed target (main host + port).
   * @param {string} name
   * @param {number} listenPort
   * @param {() => number | null | undefined} targetPort
   */
  startMainRelay(name, listenPort, targetPort) {
    const relay = createRelay({
      name, port: listenPort, bind: '0.0.0.0', log,
      allow: this.cfg.lanAllow,
      resolveTarget: () => (targetPort() ? { host: this.cfg.mainHost, port: targetPort() } : null),
      validateTarget: (t) => t.host === this.cfg.mainHost && t.port === targetPort(),
    });
    this.relays.set(name, relay);
    relay.start().catch(e => log.warn(`relay ${name} could not listen on ${listenPort}: ${e.message}`));
  }

  /** (Re)create relays for shared-back printers to match sharedSpecs(). */
  syncSharedRelays() {
    const specs = this.sharedSpecs();
    const keep = new Set(specs.map(s => `share:${s.id}`));
    for (const [k, r] of this.relays) if (k.startsWith('share:') && !keep.has(k)) { r.stop(); this.relays.delete(k); }
    for (const spec of specs) {
      const key = `share:${spec.id}`;
      if (this.relays.has(key)) continue;
      const relay = createRelay({
        name: `share ${spec.id}`, port: spec.relay, bind: '0.0.0.0', log,
        allow: this.cfg.tailnetAllow,
        resolveTarget: () => D.resolvePrinter(spec, this.seen),
        validateTarget: (t) => (spec.host && t.host === spec.host) || LAN_TARGETS(t.host),
        onTargetError: () => this.discover(),
      });
      this.relays.set(key, relay);
      relay.start().catch(e => log.warn(`relay ${key} could not listen on ${spec.relay}: ${e.message}`));
    }
  }

  /** @returns {Array<{ id: string, name: string, model: string, rp: string, relayPort: number, address: string|null, via: string }>} */
  sharedStatus() {
    return this.sharedSpecs().map((s) => {
      const t = D.resolvePrinter(s, this.seen);
      const d = this.seen.printers.find(p => t && p.address === t.host);
      return { id: s.id, name: s.name, model: d ? d.txt.ty || '' : '', rp: s.rp, relayPort: s.relay, address: t ? t.host : null, via: t ? t.via : '' };
    });
  }

  /** @returns {object} status snapshot for the status server (no secrets) */
  snapshot() {
    const relays = [...this.relays.values()].map(r => r.stats());
    const fresh = this.lastHeartbeat && Date.now() - Date.parse(this.lastHeartbeat) < this.config.heartbeatSec * 3000;
    return {
      name: this.cfg.name,
      version: VERSION,
      mainHost: this.cfg.mainHost,
      paired: this.paired,
      lastHeartbeat: this.lastHeartbeat,
      lastError: this.lastError,
      healthy: Boolean(this.paired && fresh && relays.every(r => r.ok)),
      relays,
      announced: [
        ...this.config.printers.map(p => ({ name: `${p.name} @ ${this.cfg.siteLabel}`, type: this.config.ipps ? '_ipp._tcp + _ipps._tcp' : '_ipp._tcp' })),
        ...(this.config.scanner && this.cfg.esclPort ? [{ name: `${this.config.scanner.name} @ ${this.cfg.siteLabel}`, type: '_uscan._tcp' }] : []),
      ],
      shared: this.sharedStatus(),
      discovered: D.localPrinters(this.seen.printers).map(p => ({ name: p.name, address: p.address })),
    };
  }

  /** Start everything and the periodic loops. */
  async start() {
    if (this.cfg.ippPort) this.startMainRelay('ipp', this.cfg.ippPort, () => this.cfg.mainIppPort);
    if (this.cfg.statusPort) {
      this.status = createStatusServer(() => this.snapshot());
      this.status.listen(this.cfg.statusPort, this.cfg.statusBind, () => log.info(`status page on ${this.cfg.statusBind}:${this.cfg.statusPort}`));
    }
    const safe = (fn) => () => fn().catch((e) => { this.lastError = String(e.message || e).slice(0, 200); log.warn(this.lastError); });
    const discoverLoop = safe(async () => { await this.discover(); this.syncSharedRelays(); });
    const heartbeatLoop = safe(() => this.heartbeat());
    await discoverLoop();
    await heartbeatLoop();
    this.timers.push(setInterval(discoverLoop, this.cfg.discoverySec * 1000));
    const hb = () => {
      if (this.stopped) return;
      this.timers.push(setTimeout(async () => { await heartbeatLoop(); hb(); }, this.config.heartbeatSec * 1000));
    };
    hb();
  }

  /** Stop loops, relays and the status server. */
  async stop() {
    this.stopped = true;
    for (const t of this.timers) { clearInterval(t); clearTimeout(t); }
    await Promise.all([...this.relays.values()].map(r => r.stop()));
    if (this.status) await new Promise(r => this.status.close(() => r()));
  }
}

/**
 * `healthcheck` sub-command: GET /healthz on the local status port.
 * @param {number} port
 * @returns {Promise<number>} process exit code
 */
function healthcheck(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port, path: '/healthz', timeout: 5000 }, (res) => { res.resume(); resolve(res.statusCode === 200 ? 0 : 1); });
    req.on('timeout', () => { req.destroy(); resolve(1); });
    req.on('error', () => resolve(1));
  });
}

if (require.main === module) {
  let cfg = null;
  try {
    cfg = loadConfig();
  } catch (e) {
    console.error(e.message);
    process.exitCode = 2;
  }
  if (cfg && process.argv[2] === 'healthcheck') {
    healthcheck(cfg.statusPort || 8088).then((code) => { process.exitCode = code; });
  } else if (cfg) {
    const sat = new Satellite(cfg);
    sat.start();
    // Stopping timers, relays and the status server lets the event loop drain.
    const shutdown = () => { sat.stop(); };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
  }
}

module.exports = { Satellite, idFromName, healthcheck, VERSION };
