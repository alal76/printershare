// Beta test version v1.3.0
'use strict';

/**
 * @module routes/setup
 * @description "Drivers & setup" — everything a client computer or phone
 * needs to use the shared printers and scanners without identifying the
 * printer model first.
 *
 * GET /api/v1/setup                                   – shared printers + scanners, per-OS downloads
 * GET /api/v1/setup/printers/:queue/install.sh        – macOS/Linux installer (lpadmin)
 * GET /api/v1/setup/printers/:queue/install.ps1       – Windows 10/11 PowerShell installer
 * GET /api/v1/setup/printers/:queue/install.bat       – .bat wrapper (ExecutionPolicy Bypass)
 * GET /api/v1/setup/printers/:queue/airprint.mobileconfig – iPhone/iPad AirPrint profile
 * GET /api/v1/setup/printers/:queue/ppd               – the queue's PPD, as served by CUPS
 * GET /api/v1/setup/printers/:queue/drivers/:os/:file – admin-supplied vendor driver file
 *
 * Auth: behind the normal session auth, unless PORTAL_PUBLIC_SETUP=true, in
 * which case app.js lets unauthenticated GETs through to this router only.
 *
 * Hosts in generated URLs come from PRINTERSHARE_HOST (if set) or the
 * request's Host header, and are strictly validated (lib/setup-scripts).
 * With `?via=tailscale` (every endpoint above) they come from
 * PRINTERSHARE_TAILSCALE_HOST or the detected Tailscale MagicDNS name
 * instead, for clients that use the printers over Tailscale (no Bonjour
 * there, so printers are added by address).
 */

const express = require('express');
const fs      = require('node:fs');
const http    = require('node:http');
const path    = require('node:path');
const { runCupsSync } = require('../lib/deployment');
const { collectSaneRaw, parseSaneScanners } = require('../lib/sane-scanners');
const { lookupByMakeModel } = require('../lib/device-quirks');
const S = require('../lib/setup-scripts');
const { generateAirPrintProfile } = require('../lib/mobileconfig');
const { tailscaleClientHost } = require('../lib/tailscale');

const DEFAULT_DRIVERS_DIR = '/var/lib/printershare/drivers';
const PPD_MAX_BYTES = 2 * 1024 * 1024;

/** @returns {string} DRIVERS_DIR or the default /var/lib/printershare/drivers */
function driversDir() {
  return process.env.DRIVERS_DIR || DEFAULT_DRIVERS_DIR;
}

/**
 * IPP port clients should use in generated URLs (CUPS_PUBLIC_PORT, e.g. when
 * a NAT/proxy maps a different port); invalid values fall back to 631.
 * @returns {number}
 */
function publicCupsPort() {
  const p = Number.parseInt(process.env.CUPS_PUBLIC_PORT || '631', 10);
  return Number.isInteger(p) && p > 0 && p < 65536 ? p : 631;
}

/** True when PORTAL_PUBLIC_SETUP=true (read live so Settings changes apply). */
function isPublicSetupEnabled() {
  return String(process.env.PORTAL_PUBLIC_SETUP || '').toLowerCase() === 'true';
}

/**
 * Parse `lpoptions -p <queue>` output: space-separated key=value pairs
 * where values may be single-quoted.
 * @param {string} out
 * @returns {Record<string, string>}
 */
function parseLpoptions(out) {
  const result = {};
  const re = /([A-Za-z0-9_-]+)=(?:'([^']*)'|(\S*))/g;
  let m;
  while ((m = re.exec(out)) !== null) result[m[1]] = m[2] ?? m[3] ?? '';
  return result;
}

/**
 * Default queue provider: CUPS destinations via `lpstat -e` plus
 * per-queue attributes via `lpoptions -p`. Invalid names are skipped.
 * @returns {Array<{ name: string, info: string, makeModel: string, location: string, shared: boolean }>}
 *          (empty if lpstat fails)
 */
function listCupsQueues() {
  let names = [];
  try {
    names = runCupsSync(['lpstat', '-e'], 5_000).split('\n').map(s => s.trim()).filter(Boolean);
  } catch {
    return [];
  }
  return names.filter(S.isValidQueueName).map((name) => {
    let opts = {};
    try { opts = parseLpoptions(runCupsSync(['lpoptions', '-p', name], 3_000)); } catch { /* keep defaults */ }
    return {
      name,
      info:      opts['printer-info'] || name,
      makeModel: opts['printer-make-and-model'] || '',
      location:  opts['printer-location'] || '',
      shared:    opts['printer-is-shared'] !== 'false',
    };
  });
}

/**
 * Default scanner provider (cached `scanimage -L`).
 * @returns {Promise<Array<{ device: string, vendor: string, model: string, type: string }>>}
 *          (empty on error)
 */
async function listScanners() {
  try {
    return parseSaneScanners(await collectSaneRaw());
  } catch {
    return [];
  }
}

/**
 * Fetch `/printers/<queue>.ppd` from CUPS. Resolves to the PPD text or null.
 * @param {string} queue
 * @returns {Promise<string | null>}
 */
function fetchPpdFromCups(queue) {
  const host = process.env.CUPS_HOST || 'localhost';
  const port = Number.parseInt(process.env.CUPS_PORT || '631', 10);
  return new Promise((resolve) => {
    const req = http.get({ host, port, path: `/printers/${encodeURIComponent(queue)}.ppd`, timeout: 5_000 }, (res) => {
      if (res.statusCode !== 200) { res.resume(); resolve(null); return; }
      let size = 0;
      const chunks = [];
      res.on('data', (c) => {
        size += c.length;
        if (size > PPD_MAX_BYTES) { req.destroy(); resolve(null); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve(text.startsWith('*PPD-Adobe') ? text : null);
      });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}

/**
 * Resolve the host clients should use. Returns null when neither the
 * configured override nor the Host header is a valid host.
 * @param {import('express').Request} req
 * @returns {ReturnType<typeof S.parseHost>} `{ hostname, port }` or null
 */
function resolveHost(req) {
  const configured = process.env.PRINTERSHARE_HOST;
  if (configured) return S.parseHost(configured);
  return S.parseHost(req.get('host'));
}

/**
 * Host for tailnet clients (`?via=tailscale`): PRINTERSHARE_TAILSCALE_HOST,
 * else the MagicDNS name / tailnet IP from the health route's cached
 * `tailscale status --json`. Null when Tailscale isn't connected and
 * nothing is configured.
 * @param {() => { connected: boolean, ip: string | null, dnsName: string | null }} getStatus
 */
function resolveTailscaleHost(getStatus) {
  return tailscaleClientHost({
    configured: process.env.PRINTERSHARE_TAILSCALE_HOST || '',
    status: getStatus(),
    parseHost: S.parseHost,
  });
}

/** Default Tailscale status provider (lazy require: avoids loading routes at import). */
function defaultTailscaleStatus() {
  try { return require('./health').tailscaleStatus(); } catch { return { connected: false, ip: null, dnsName: null }; }
}

/**
 * ForceTLS for AirPrint profiles: when guest printing is off, CUPS requires
 * authentication and (DefaultEncryption Required) TLS, so iOS must use IPPS.
 * `?tls=1|0` overrides.
 * @param {import('express').Request} req
 */
function airprintForceTls(req) {
  if (req.query.tls === '1') return true;
  if (req.query.tls === '0') return false;
  return String(process.env.GUEST_PRINTING || '').toLowerCase() !== 'true';
}

/**
 * List admin-supplied driver files for one queue, keyed by OS.
 * Only regular files whose names pass validation are listed.
 * @param {string} queue
 * @returns {Record<string, string[]>}
 */
function listLocalDrivers(queue) {
  const out = {};
  for (const os of S.DRIVER_OSES) {
    const dir = S.driverPath(driversDir(), queue, os);
    if (!dir) continue;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    const files = entries.filter(e => e.isFile() && S.isValidDriverFile(e.name)).map(e => e.name).sort();
    if (files.length) out[os] = files;
  }
  return out;
}

/**
 * Vendor driver download links for a printer model, from the device-quirks
 * catalogue's `vendor_drivers`. Only https:// vendor links from the
 * catalogue are passed to the UI.
 * @param {string} makeModel CUPS printer-make-and-model
 * @returns {Array<{ label: string, url: string }>}
 */
function vendorDriversFor(makeModel) {
  const rec = lookupByMakeModel(makeModel);
  const links = Array.isArray(rec?.vendor_drivers) ? rec.vendor_drivers : [];
  return links
    .filter(l => l && typeof l.url === 'string' && /^https:\/\/[^\s"'<>]+$/.test(l.url))
    .map(l => ({ label: String(l.label || l.url), url: l.url }));
}

/**
 * Build the /api/v1/setup router. The data providers are injectable so
 * tests can run without CUPS/SANE; the default export uses the real ones.
 * @param {{ listQueues?: typeof listCupsQueues, listScanners?: typeof listScanners, fetchPpd?: typeof fetchPpdFromCups,
 *           tailscaleStatus?: typeof defaultTailscaleStatus }} [deps]
 * @returns {import('express').Router}
 */
function createSetupRouter(deps = {}) {
  const getQueues   = deps.listQueues   || listCupsQueues;
  const getScanners = deps.listScanners || listScanners;
  const getPpd      = deps.fetchPpd     || fetchPpdFromCups;
  const getTsStatus = deps.tailscaleStatus || defaultTailscaleStatus;
  const router = express.Router();

  /**
   * Host + portal base for this request: LAN (PRINTERSHARE_HOST / Host
   * header) or, with `?via=tailscale`, the tailnet host.
   * @returns {{ via: 'lan'|'tailscale', host: { hostname: string, port: number | null }, portalBase: string }
   *           | { error: string, status: number }}
   */
  function target(req) {
    if (req.query.via === 'tailscale') {
      const ts = resolveTailscaleHost(getTsStatus);
      if (!ts) return { status: 409, error: 'Tailscale is not connected and PRINTERSHARE_TAILSCALE_HOST is not set' };
      const host = { hostname: ts.hostname, port: ts.port };
      return { via: 'tailscale', host, portalBase: S.buildPortalBase(req.protocol, host) };
    }
    const host = resolveHost(req);
    if (!host) return { status: 400, error: 'Invalid Host header — set PRINTERSHARE_HOST' };
    return { via: 'lan', host, portalBase: S.buildPortalBase(req.protocol, host) };
  }

  // Everything here is a download or a listing — never cache across users.
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });

  /**
   * Validate :queue, resolve host, and look the queue up in CUPS, then call
   * `handler(req, res, { queue, urls, printer })`.
   * Responds 400 for a bad queue name or Host, 404 if the queue is unknown.
   */
  function withQueue(handler) {
    return async (req, res) => {
      const { queue } = req.params;
      if (!S.isValidQueueName(queue)) return res.status(400).json({ error: 'Invalid queue name' });
      const t = target(req);
      if ('error' in t) return res.status(t.status).json({ error: t.error });
      const found = (await getQueues()).find(q => q.name === queue);
      if (!found) return res.status(404).json({ error: 'Printer not found' });
      const urls = S.buildPrinterUrls({ hostname: t.host.hostname, cupsPort: publicCupsPort(), queue, portalBase: t.portalBase, via: t.via });
      return handler(req, res, { queue, urls, printer: found, target: t });
    };
  }

  /** Send `body` as a download (`Content-Disposition: attachment`). */
  function sendScript(res, filename, contentType, body) {
    res.setHeader('Content-Type', `${contentType}; charset=utf-8`);
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.send(body);
  }

  /**
   * GET /api/v1/setup — everything the Drivers & setup page renders.
   * Query: `via=tailscale` builds every URL for the tailnet host.
   * @returns 200 `{ host, portalBase, via, tailscale: { available, host, source },
   *          publicSetup, guestPrinting, detectedOs, scanWebUrl, printers: [{ name, info,
   *          makeModel, location, shared, urls, vendorDrivers, localDrivers }],
   *          scanners: [{ device, vendor, model, type }] }`; 400 if no valid
   *          host can be determined; 409 for via=tailscale without a tailnet host.
   */
  router.get('/', async (req, res) => {
    const t = target(req);
    if ('error' in t) return res.status(t.status).json({ error: t.error });
    const { host, portalBase } = t;
    const ts = resolveTailscaleHost(getTsStatus);
    const [queues, scanners] = await Promise.all([getQueues(), getScanners()]);

    const printers = queues.map((q) => ({
      ...q,
      urls:          S.buildPrinterUrls({ hostname: host.hostname, cupsPort: publicCupsPort(), queue: q.name, portalBase, via: t.via }),
      vendorDrivers: vendorDriversFor(q.makeModel),
      localDrivers:  listLocalDrivers(q.name),
    }));

    res.json({
      host:        host.hostname,
      portalBase,
      via:         t.via,
      tailscale:   { available: Boolean(ts), host: ts ? ts.hostname : null, source: ts ? ts.source : null },
      publicSetup: isPublicSetupEnabled(),
      guestPrinting: String(process.env.GUEST_PRINTING || '').toLowerCase() === 'true',
      detectedOs:  S.detectOs(req.get('user-agent')),
      scanWebUrl:  `${portalBase}/scanner/`,
      printers,
      scanners:    scanners.map(s => ({ device: s.device, vendor: s.vendor, model: s.model, type: s.type })),
    });
  });

  // GET …/install.sh|.ps1|.bat — per-queue installer scripts generated by
  // lib/setup-scripts (download as attachment; 400/404 via withQueue).
  router.get('/printers/:queue/install.sh', withQueue((_req, res, { queue, urls }) => {
    sendScript(res, `printershare-${queue}.sh`, 'text/x-shellscript',
      S.generateShInstaller({ queue, urls }));
  }));

  router.get('/printers/:queue/install.ps1', withQueue((_req, res, { queue, urls }) => {
    sendScript(res, `printershare-${queue}.ps1`, 'text/plain',
      S.generatePs1Installer({ queue, urls }));
  }));

  router.get('/printers/:queue/install.bat', withQueue((_req, res, { queue, urls }) => {
    sendScript(res, `printershare-${queue}.bat`, 'text/plain',
      S.generateBatWrapper({ queue, urls }));
  }));

  // GET …/airprint.mobileconfig — unsigned AirPrint profile for iPhone/iPad
  // (LAN or ?via=tailscale host). iOS shows it as "Unverified"; see
  // lib/mobileconfig.js. Content type makes Safari offer the install.
  router.get('/printers/:queue/airprint.mobileconfig', withQueue((req, res, { queue, printer, target: t }) => {
    let body;
    try {
      body = generateAirPrintProfile({
        queue,
        host:        t.host.hostname,
        port:        publicCupsPort(),
        forceTls:    airprintForceTls(req),
        displayName: printer.info,
        variant:     t.via,
      });
    } catch (err) {
      return res.status(400).json({ error: String(err.message) });
    }
    const suffix = t.via === 'tailscale' ? '-tailscale' : '';
    res.setHeader('Content-Type', 'application/x-apple-aspen-config');
    res.setHeader('Content-Disposition', `attachment; filename="PrinterShare-${queue}${suffix}.mobileconfig"`);
    return res.send(body);
  }));

  // GET …/ppd — the queue's PPD proxied from CUPS; 404 for driverless
  // queues (no PPD) or when CUPS is unreachable.
  router.get('/printers/:queue/ppd', withQueue(async (_req, res, { queue }) => {
    const ppd = await getPpd(queue);
    if (!ppd) return res.status(404).json({ error: 'This queue has no PPD (driverless queue or CUPS unreachable)' });
    return sendScript(res, `${queue}.ppd`, 'application/vnd.cups-ppd', ppd);
  }));

  // Vendor driver files dropped by the admin into DRIVERS_DIR/<queue>/<os>/.
  // Does not require the queue to exist in CUPS (files are admin-managed),
  // but every path component is validated and the real path must stay
  // inside DRIVERS_DIR (symlinks are resolved before the check).
  router.get('/printers/:queue/drivers/:os/:file', (req, res) => {
    const { queue, os, file } = req.params;
    const target = S.driverPath(driversDir(), queue, os, file);
    if (!target) return res.status(400).json({ error: 'Invalid driver path' });
    let real;
    let baseReal;
    try {
      baseReal = fs.realpathSync(path.resolve(driversDir()));
      real = fs.realpathSync(target);
    } catch {
      return res.status(404).json({ error: 'Driver file not found' });
    }
    if (!real.startsWith(baseReal + path.sep)) return res.status(400).json({ error: 'Invalid driver path' });
    let stat;
    try { stat = fs.statSync(real); } catch { return res.status(404).json({ error: 'Driver file not found' }); }
    if (!stat.isFile()) return res.status(404).json({ error: 'Driver file not found' });
    res.setHeader('Content-Type', 'application/octet-stream');
    return res.download(real, file);
  });

  return router;
}

// Default export is the live router (mounted by app.js); the helpers are
// exported for app.js (isPublicSetupEnabled) and tests.
module.exports = createSetupRouter();
module.exports.createSetupRouter = createSetupRouter;
module.exports.isPublicSetupEnabled = isPublicSetupEnabled;
module.exports.parseLpoptions = parseLpoptions;
module.exports.listCupsQueues = listCupsQueues;
module.exports.listScanners = listScanners;
