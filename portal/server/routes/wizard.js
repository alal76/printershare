// Beta test version v1.3.0
'use strict';

/**
 * @module routes/wizard
 * @description Setup-wizard REST endpoints.
 *
 * GET  /api/v1/wizard/state                – Returns the persisted wizard state
 * POST /api/v1/wizard/state                – Advances the wizard step and merges config
 * GET  /api/v1/wizard/prereqs              – Checks platform prerequisites (docker compose / systemd) + rclone
 * GET  /api/v1/wizard/scan-devices         – SANE scanners (`scanimage -L`)
 * GET  /api/v1/wizard/discover-network     – mDNS printers/scanners (avahi-browse)
 * POST /api/v1/wizard/adopt-network-device – add a network printer to CUPS (driverless)
 * GET  /api/v1/wizard/quirks               – device-quirks record for a VID:PID / make
 * POST /api/v1/wizard/apply-quirks         – re-run apply-device-quirks.sh (native only)
 * GET  /api/v1/wizard/driver-check         – is a print/scan driver available?
 * POST /api/v1/wizard/driver-install       – apt-get driver install, streamed via SSE
 * POST /api/v1/wizard/rclone-auth          – Creates an rclone remote from a pasted token or S3 keys
 * POST /api/v1/wizard/build                – Persists .env and (Docker mode) brings the stack up via SSE
 * POST /api/v1/wizard/reset                – Clears persisted state
 *
 * Wizard state (current step, completed flag, collected config) lives in
 * PORTAL_DATA_DIR/wizard-state.json; only /build writes config to the env
 * file. Security settings (admin password, ALLOWED_NETWORKS, guest
 * capabilities) are NOT handled here — the wizard's Security step talks to
 * routes/security.js directly.
 *
 * SSE endpoints (driver-install, build) emit `data: {"type", "data"}` frames
 * with type `log` | `error` | `complete`.
 */

const router = require('express').Router();
const { renderXpsHook, XPS_HOOK_PATH } = require('../lib/virtual-printers');
const fs     = require('node:fs');
const path   = require('node:path');
const { spawn, execSync, execFileSync, spawnSync } = require('node:child_process');
const { writeRemote, normaliseToken } = require('../lib/rclone-config');
const { sanitizePatch } = require('./settings');
const { isNative, cupsCmd, scanCmd } = require('../lib/deployment');
const quirks = require('../lib/device-quirks');
const { DOTENV_PATH } = require('../lib/env');

/** Allowed characters in a printer/scanner make field. */
const SAFE_MAKE = /^[A-Za-z0-9 _-]{1,64}$/;

const DATA_DIR   = process.env.PORTAL_DATA_DIR || '/app/data';
const STATE_FILE = path.join(DATA_DIR, 'wizard-state.json');

/**
 * Load the wizard state from disk.
 * @returns {{ step: number, completed: boolean, config: Record<string,string> }}
 */
function loadState() {
  try {
    if (fs.existsSync(STATE_FILE)) {
      return JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
    }
  } catch { /* ignore corrupt state */ }
  return { step: 0, completed: false, config: {} };
}

/**
 * Persist the wizard state to disk.
 * @param {{ step: number, completed: boolean, config: Record<string,string> }} state
 */
function saveState(state) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

/**
 * GET /api/v1/wizard/state
 * @returns 200 `{ step, completed, config }` (defaults if no state file)
 */
router.get('/state', (_req, res) => {
  res.json(loadState());
});

/**
 * POST /api/v1/wizard/state — advance wizard step
 * Body: `{ step: number, data?: object }` — `data` is shallow-merged into
 * the stored config (not validated here; /build validates before writing).
 * @returns 200 `{ ok: true, state }`; 400 if `step` is not a number.
 */
router.post('/state', (req, res) => {
  // Express 5 leaves req.body undefined when there is no JSON body.
  const { step, data } = req.body ?? {};
  if (typeof step !== 'number') {
    return res.status(400).json({ error: 'step must be a number' });
  }
  const state = loadState();
  state.step   = step;
  state.config = { ...state.config, ...data };
  saveState(state);
  res.json({ ok: true, state });
});

/**
 * Merge key=value pairs from config object into the .env file.
 * Only keys that pass sanitizePatch validation are written. (Like
 * lib/env writeEnvPatch, blank lines are dropped on rewrite.)
 * @param {string} dotenvPath
 * @param {Record<string, unknown>} config
 * @throws {Error} if a value fails validation or the file can't be written
 */
function mergeEnv(dotenvPath, config) {
  const clean = sanitizePatch(config);
  let existing = '';
  try { existing = fs.readFileSync(dotenvPath, 'utf8'); } catch { /* new file */ }
  const lines = existing.split('\n');
  for (const [k, v] of Object.entries(clean)) {
    const idx = lines.findIndex(l => l.startsWith(`${k}=`));
    const line = `${k}=${String(v)}`;
    if (idx >= 0) lines[idx] = line;
    else lines.push(line);
  }
  fs.writeFileSync(dotenvPath, lines.filter(Boolean).join('\n') + '\n');
}

/**
 * Write one SSE frame.
 * @param {import('express').Response} res
 * @param {'log'|'error'|'complete'} type
 * @param {string} data
 */
function sendSse(res, type, data) {
  res.write(`data: ${JSON.stringify({ type, data })}\n\n`);
}

/**
 * Build a spawn-friendly argv pair for running a shell command "inside" a
 * service. In Docker mode this uses `docker exec <container>`; in native
 * mode the argv is run directly on the host.
 * @param {string}   container  e.g. 'ps-cups'
 * @param {string[]} args       e.g. ['apt-get', 'update', '-qq']
 * @returns {{ cmd: string, args: string[] }}
 */
function execIn(container, args) {
  if (isNative()) return { cmd: args[0], args: args.slice(1) };
  return { cmd: 'docker', args: ['exec', container, ...args] };
}

/**
 * GET /api/v1/wizard/prereqs — check required tools are available
 * In native mode the `dockerCompose` slot reports systemd + cups.service
 * instead (key name kept for the UI).
 * @returns 200 `{ dockerCompose: { ok, detail }, rclone: { ok, detail } }`
 */
router.get('/prereqs', (_req, res) => {
  const result = {};

  if (isNative()) {
    // Native LXC / bare-metal: check systemd + cups unit instead of docker.
    try {
      const ver = execSync('systemctl --version 2>&1', { timeout: 3000, encoding: 'utf8' })
        .trim().split('\n')[0];
      const cupsActive = execSync('systemctl is-active cups 2>&1', { timeout: 3000, encoding: 'utf8' }).trim();
      const ok = cupsActive === 'active';
      result.dockerCompose = {
        ok,
        detail: ok ? `${ver} (native, cups active)` : `${ver} (cups: ${cupsActive})`,
      };
    } catch (e) {
      result.dockerCompose = { ok: false, detail: `systemd unavailable: ${String(e.message).slice(0, 200)}` };
    }
  } else {
    try {
      const ver = execSync('docker compose version 2>&1', { timeout: 5000, encoding: 'utf8' }).trim();
      result.dockerCompose = { ok: true, detail: ver.split('\n')[0] };
    } catch {
      result.dockerCompose = { ok: false, detail: 'docker compose plugin not found' };
    }
  }

  try {
    const ver = execSync('rclone version 2>&1', { timeout: 5000, encoding: 'utf8' })
      .trim().split('\n')[0];
    result.rclone = { ok: true, detail: ver };
  } catch {
    result.rclone = { ok: false, detail: 'rclone not installed' };
  }

  res.json(result);
});

// ─── Driver package maps ──────────────────────────────────────────────────
// Packages that are NOT pre-installed in the cups/scanservjs images but may be
// required for specific devices.  Pre-installed: hplip, gutenprint, foomatic-db.

/** Extra apt packages needed in the CUPS container per printer make (lowercase). */
const PRINT_PKG_MAP = {
  epson:   ['printer-driver-escpr'],
  brother: ['printer-driver-brlaser'],
  samsung: ['printer-driver-splix'],
  lexmark: ['printer-driver-foo2zjs'],
  // hp, canon, ricoh, xerox — covered by pre-installed packages
};

/** Extra apt packages needed in the scanservjs container per scanner make (lowercase). */
const SCAN_PKG_MAP = {
  hp:      ['libsane-hpaio'],
  // epson — the epson2 backend ships in libsane1 (no libsane-epson2 package);
  //         epsonscan2 is a vendor download (scripts/vendor-drivers.sh)
  brother: ['libsane-hpaio'],
  // canon — sane-airscan already installed; escl covered
};

/**
 * Merge per-device quirks (data/device-quirks.json, by VID:PID) with the
 * make-level fallback map above. The quirks DB is the authoritative source
 * for newly-supported devices; the legacy maps cover callers that only
 * know the brand name and not the USB id.
 *
 * @param {string} make
 * @param {'print' | 'scan'} cap
 * @param {string} [vidpid]
 * @returns {string[]} de-duplicated apt package names
 */
function packagesForCap(make, cap, vidpid) {
  const fromQuirks = quirks.packagesFor(vidpid || '', make || '', [cap]);
  const fromMap = (cap === 'print' ? PRINT_PKG_MAP : SCAN_PKG_MAP)[(make || '').toLowerCase()] || [];
  return [...new Set([...fromQuirks, ...fromMap])];
}

/** Packages needed to print with this device. @returns {string[]} */
function printPackages(make, vidpid) {
  return packagesForCap(make, 'print', vidpid);
}
/** Packages needed to scan with this device. @returns {string[]} */
function scanPackages(make, vidpid) {
  return packagesForCap(make, 'scan', vidpid);
}

// GET /api/v1/wizard/scan-devices — list SANE-visible scanners via scanimage -L
// Returns 200 `{ scanners: [{ device, description }], raw }` (always 200;
// on failure scanners is empty and raw holds the error).
router.get('/scan-devices', (_req, res) => {
  try {
    const { cmd, args } = scanCmd(['scanimage', '-L']);
    const r = spawnSync(cmd, args, { timeout: 20000, encoding: 'utf8' });
    const raw = ((r.stdout || '') + (r.stderr || '')).trim();
    // Each line: device `backend:path' is a <description>
    const scanners = [];
    for (const line of raw.split('\n')) {
      const m = line.match(/^device [`']([^`']+)[`'] is a (.+)$/);
      if (m) scanners.push({ device: m[1], description: m[2].trim() });
    }
    res.json({ scanners, raw });
  } catch (err) {
    res.json({ scanners: [], raw: String(err.message) });
  }
});

/**
 * GET /api/v1/wizard/discover-network
 * Discover network-connected printers and scanners via mDNS (avahi-browse).
 * Returns a list of devices with their IPP URIs so the wizard can present
 * them for one-click adoption — no IP address entry required.
 *
 * Supports both USB-attached devices exposed over the network (IPP-over-USB
 * via ipp-usb / AirPrint) and standalone network printers/scanners.
 *
 * Gracefully returns an empty list if avahi-browse is not installed.
 * @returns 200 `{ devices: [{ name, service, hostname, address, port,
 *          proto, uri, kind: 'printer'|'scanner', source: 'mdns' }] }`,
 *          de-duplicated by address:port.
 */
router.get('/discover-network', (_req, res) => {
  const devices = [];

  // avahi-browse in parseable (-p) + terminate-after-browse (-t) + resolve (-r) mode.
  // Service types: _ipp._tcp  _ipps._tcp (printers), _uscan._tcp  _uscans._tcp (scanners)
  const avahiArgs = [
    '-r', '-t', '-p',
    '_ipp._tcp,_ipps._tcp,_uscan._tcp,_uscans._tcp',
  ];

  try {
    const r = spawnSync('avahi-browse', avahiArgs, {
      timeout: 8000,
      encoding: 'utf8',
    });
    const out = (r.stdout || '') + (r.stderr || '');

    // Parseable output line format (= means resolved):
    // =;eth0;IPv4;HP LaserJet M404n;_ipp._tcp;local;hp.local;192.168.1.5;631;...
    for (const line of out.split('\n')) {
      if (!line.startsWith('=')) continue;
      const parts = line.split(';');
      if (parts.length < 9) continue;
      const [, , proto, name, service, , hostname, address, portStr] = parts;
      if (!address || address === '0.0.0.0' || address === '::1') continue;

      const port    = Number.parseInt(portStr, 10) || 631;
      const isSecure = service.includes('ipps') || service.includes('uscans');
      const isScanner = service.includes('uscan');
      const scheme  = isSecure ? 'ipps' : 'ipp';
      // Standard CUPS IPP path; most devices respond here for driverless.
      const uri     = `${scheme}://${address}:${port}/ipp/print`;
      const kind    = isScanner ? 'scanner' : 'printer';

      devices.push({
        name:     decodeURIComponent(name.replaceAll(String.raw`\032`, ' ')),
        service,
        hostname: hostname.replace(/\.$/, ''),  // strip trailing dot
        address,
        port,
        proto,
        uri,
        kind,
        source:   'mdns',
      });
    }
  } catch {
    /* avahi-browse not available — return empty list */
  }

  // Deduplicate by address+port (same device may advertise multiple service types)
  const seen = new Set();
  const unique = devices.filter(d => {
    const key = `${d.address}:${d.port}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  res.json({ devices: unique });
});

/**
 * POST /api/v1/wizard/adopt-network-device
 * Register a network printer (IPP/IPPS) with CUPS using driverless
 * IPP Everywhere — works for any modern printer advertising _ipp._tcp.
 * Body: { name: string, uri: string }
 *
 * After adding to CUPS, the printer is automatically available via:
 *  - IPP share (CUPS re-advertises it via Bonjour)
 *  - Samba share (the scans share is pre-configured at install time)
 *  - The portal print queue
 *
 * Returns { ok, name, uri, message }; 400 for an invalid name/uri; 500
 * `{ error, detail }` if lpadmin fails. Also claims the CUPS default
 * destination if none is set.
 */
const SAFE_WIZARD_NAME = /^[A-Za-z0-9_-]{1,64}$/;
const SAFE_WIZARD_IPP  = /^ipps?:\/\/[A-Za-z0-9._\-:/]+$/;

router.post('/adopt-network-device', (req, res) => {
  const { name, uri } = req.body || {};

  if (!name || !SAFE_WIZARD_NAME.test(name)) {
    return res.status(400).json({ error: 'name must be 1-64 alphanumeric/underscore/hyphen characters' });
  }
  if (!uri || !SAFE_WIZARD_IPP.test(uri)) {
    return res.status(400).json({ error: 'uri must be a valid ipp:// or ipps:// URI' });
  }

  const { cmd: cupsExec, args: cupsExecArgs } = execIn('ps-cups', [
    'lpadmin', '-p', name, '-E', '-v', uri,
    '-m', 'everywhere',
    '-o', 'printer-is-shared=true',
  ]);

  const r = spawnSync(cupsExec, cupsExecArgs, { timeout: 20_000, encoding: 'utf8' });
  if (r.status !== 0) {
    return res.status(500).json({
      error: 'lpadmin failed',
      detail: (r.stderr || r.stdout || `exit ${r.status}`).slice(0, 400),
    });
  }

  // Enable + accept the queue so it can receive jobs immediately
  const { cmd: ena, args: enaArgs } = execIn('ps-cups', ['cupsenable', name]);
  spawnSync(ena, enaArgs, { timeout: 5_000 });
  const { cmd: acc, args: accArgs } = execIn('ps-cups', ['cupsaccept', name]);
  spawnSync(acc, accArgs, { timeout: 5_000 });

  // Only claim the default slot if nothing is set yet — mirrors
  // routes/devices.js so every add path behaves consistently and an
  // explicit user choice is never silently overridden.
  const { cmd: dQuery, args: dQueryArgs } = execIn('ps-cups', ['lpstat', '-d']);
  const dResult = spawnSync(dQuery, dQueryArgs, { timeout: 3_000, encoding: 'utf8' });
  const hasDefault = /^system default destination:/.test((dResult.stdout || '').trim());
  if (!hasDefault) {
    const { cmd: dflt, args: dfltArgs } = execIn('ps-cups', ['lpadmin', '-d', name]);
    spawnSync(dflt, dfltArgs, { timeout: 5_000 });
  }

  res.json({ ok: true, name, uri, message: `${name} added via IPP Everywhere (driverless)` });
});

// GET /api/v1/wizard/quirks — return per-device quirks record (driver hints,
// SANE backend, blacklists, ipp-usb/AirSane compatibility, notes). Used by
// the wizard UI to surface "this device needs the ULD driver" hints and by
// install scripts to consult sane_blacklist without hard-coding model logic.
router.get('/quirks', (req, res) => {
  const { vidpid = '', make = '' } = req.query;
  res.json(quirks.lookup(String(vidpid), String(make)));
});

// POST /api/v1/wizard/apply-quirks — re-run scripts/apply-device-quirks.sh
// against the connected USB devices and return the list of packages it
// suggests installing + any blacklist actions it took. Native-mode only;
// requires the portal to run as root (it does, by default, under systemd).
//
// Use this from the UI after the user plugs in a new device, so SANE
// backends are reconciled without rebooting or re-running the installer.
router.post('/apply-quirks', (_req, res) => {
  if (!isNative()) {
    return res.status(400).json({ error: 'apply-quirks is only available in native deployment mode' });
  }
  const script = path.join(__dirname, '..', '..', '..', 'scripts', 'apply-device-quirks.sh');
  if (!fs.existsSync(script)) {
    return res.status(500).json({ error: `helper script missing at ${script}` });
  }
  const r = spawnSync('bash', [script], { timeout: 30000, encoding: 'utf8' });
  const packages = (r.stdout || '').split('\n').map(s => s.trim()).filter(Boolean);
  res.json({
    ok:       r.status === 0,
    packages,
    log:      (r.stderr || '').trim(),
    exitCode: r.status,
  });
});

// GET /api/v1/wizard/driver-check — check printer + scanner driver availability
// Query params: vidpid, make, print=1, scan=1
// Returns 200 `{ vidpid, make, print, scan, quirks }` where print/scan are
// `{ ok, packages, detail }` (or null if not requested).
router.get('/driver-check', (req, res) => {
  const { vidpid = '', make = '', print: wantPrint = '0', scan: wantScan = '0' } = req.query;
  const result = { vidpid, make, print: null, scan: null };

  if (wantPrint === '1') {
    result.print = checkPrintDriver(make, vidpid);
  }

  if (wantScan === '1') {
    result.scan = checkScanDriver(make, vidpid);
  }

  result.quirks = quirks.lookup(vidpid, make);

  res.json(result);
});

/**
 * Does CUPS already have a PPD whose `lpinfo -m` line mentions `make`? If
 * not, which packages would add one?
 * @param {string} make
 * @param {string} vidpid
 * @returns {{ ok: boolean, packages: string[], detail: string }}
 */
function checkPrintDriver(make, vidpid) {
  if (make && !SAFE_MAKE.test(make)) {
    return { ok: false, packages: [], detail: 'Invalid make value' };
  }
  try {
    const { cmd, args } = cupsCmd(['lpinfo', '-m']);
    // foomatic-db + gutenprint + hplip alone list thousands of PPDs — this
    // easily exceeds spawnSync's 1MB default maxBuffer (ENOBUFS).
    const result  = spawnSync(cmd, args, { timeout: 20000, encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
    const output  = ((result.stdout || '') + (result.stderr || '')).split('\n');
    const lines   = make
      ? output.filter(l => l.toLowerCase().includes(make.toLowerCase())).slice(0, 5)
      : output.slice(0, 5);
    const hasPpd  = lines.some(l => l.trim().length > 0);
    const missing = printPackages(make, vidpid);
    let detail;
    if (hasPpd) detail = `PPD found for ${make} in CUPS`;
    else if (missing.length) detail = `No PPD yet — will install: ${missing.join(', ')}`;
    else detail = `No dedicated PPD for ${make} — generic driver will be used`;
    return { ok: hasPpd || missing.length === 0, packages: missing, detail };
  } catch (e) {
    return { ok: false, packages: [], detail: String(e.message) };
  }
}

/**
 * Does `scanimage -L` already list the device (by make, or by USB vendor
 * id)? If not, which packages might add a backend?
 * NOTE: with an empty `make`, `includes('')` is always true, so the scanner
 * is reported as found.
 * @param {string} make
 * @param {string} vidpid
 * @returns {{ ok: boolean, packages: string[], detail: string }}
 */
function checkScanDriver(make, vidpid) {
  try {
    const { cmd, args } = scanCmd(['scanimage', '-L']);
    const r = spawnSync(cmd, args, { timeout: 15000, encoding: 'utf8' });
    const saneList = (r.stdout || '') + (r.stderr || '');
    const found    = saneList.toLowerCase().includes(make.toLowerCase()) ||
                     (vidpid && saneList.includes(vidpid.split(':')[0]));
    const missing  = scanPackages(make, vidpid);
    let detail;
    if (found) detail = 'Scanner found by SANE';
    else if (missing.length) detail = `Scanner not visible to SANE — will install: ${missing.join(', ')}`;
    else detail = 'Scanner not visible yet — try reconnecting USB after setup';
    return { ok: found || missing.length === 0, packages: missing, detail };
  } catch (e) {
    return { ok: false, packages: [], detail: String(e.message) };
  }
}

// POST /api/v1/wizard/driver-install — SSE streaming apt-get driver installation
// Body: { make, capabilities: ['print'|'scan', ...] | "print,scan", vidpid? }
// make "Virtual-PDF" / "Virtual-XPS" creates a software printer instead.
// Runs on the host in native mode, in ps-cups / ps-scanservjs in Docker.
router.post('/driver-install', (req, res) => {
  const { make = '', capabilities = [] } = req.body || {};
  const caps = Array.isArray(capabilities) ? capabilities : String(capabilities).split(',');

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  // Virtual printer path — install packages then create CUPS queue
  if (make === 'Virtual-PDF' || make === 'Virtual-XPS') {
    return installVirtualPrinter(make, res);
  }

  const tasks = [];
  const printPkgs = caps.includes('print') ? printPackages(make, req.body?.vidpid) : [];
  const scanPkgs  = caps.includes('scan')  ? scanPackages(make, req.body?.vidpid)  : [];

  if (printPkgs.length) {
    tasks.push({ container: 'ps-cups',       packages: printPkgs, label: 'print driver' });
  }
  if (scanPkgs.length) {
    tasks.push({ container: 'ps-scanservjs', packages: scanPkgs,  label: 'scan driver'  });
  }

  if (!tasks.length) {
    sendSse(res, 'log', 'All required drivers are already present — nothing to install.');
    sendSse(res, 'complete', 'No installations needed');
    res.end();
    return;
  }

  // Persist print packages into wizard config so Review & Build can bake them into the image
  persistExtraPackages(printPkgs);

  // Run apt-get update once, then install each task in sequence
  const updateLabel = isNative() ? 'host' : 'ps-cups';
  sendSse(res, 'log', `==> Updating package lists (${updateLabel})...`);
  const upd = execIn('ps-cups', ['apt-get', 'update', '-qq']);
  const update = spawn(upd.cmd, upd.args, {
    env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
  });
  update.on('error', () => runTasks(tasks, res));  // non-fatal
  update.on('close', () => runTasks(tasks, res));

  req.on('close', () => update.kill());
});

/**
 * Install a virtual (software-only) CUPS printer — either PDF or XPS.
 *
 * PDF:  installs cups-pdf, registers a "Virtual-PDF" CUPS queue backed by cups-pdf.
 * XPS:  installs cups-pdf + ghostscript, registers a "Virtual-XPS" CUPS queue;
 *       a PostProcessing hook converts each PDF output to XPS via ghostscript xpswrite.
 */
function installVirtualPrinter(make, res) {
  const isPdf    = make === 'Virtual-PDF';
  const queueName = isPdf ? 'Virtual-PDF' : 'Virtual-XPS';
  const packages  = isPdf ? ['printer-driver-cups-pdf'] : ['printer-driver-cups-pdf', 'ghostscript'];
  const label     = isPdf ? 'PDF' : 'XPS';

  const target = isNative() ? 'host' : 'ps-cups';
  sendSse(res, 'log', `==> Installing ${label} virtual printer packages (${packages.join(', ')}) on ${target}...`);

  const upd = execIn('ps-cups', ['apt-get', 'update', '-qq']);
  const update = spawn(upd.cmd, upd.args, {
    env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' },
  });
  update.on('error', () => doInstallVirtual(packages, queueName, isPdf, res));
  update.on('close', () => doInstallVirtual(packages, queueName, isPdf, res));
}

/** apt-get install the virtual-printer packages, then create the queue (SSE). */
function doInstallVirtual(packages, queueName, isPdf, res) {
  const inst = execIn('ps-cups', [
    'apt-get', 'install', '-y', '--no-install-recommends', ...packages,
  ]);
  const install = spawn(inst.cmd, inst.args,
    { env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } });

  install.stdout.on('data', d => sendSse(res, 'log', d.toString().trimEnd()));
  install.stderr.on('data', d => sendSse(res, 'log', d.toString().trimEnd()));
  install.on('error', err => { sendSse(res, 'error', `Install error: ${err.message}`); res.end(); });
  install.on('close', code => {
    if (code !== 0) {
      sendSse(res, 'error', `apt-get exited ${code} — check container logs`);
      res.end();
      return;
    }
    sendSse(res, 'log', `✓ Packages installed`);
    if (isPdf) {
      setupPdfQueue(queueName, res);
    } else {
      setupXpsQueue(queueName, res);
    }
  });
}

/** Create a shared cups-pdf queue named `queueName` and end the SSE stream. */
function setupPdfQueue(queueName, res) {
  sendSse(res, 'log', `==> Registering ${queueName} CUPS queue...`);
  const ad = execIn('ps-cups', [
    'lpadmin', '-p', queueName, '-E', '-v', 'cups-pdf:/', '-P', '/usr/share/ppd/cups-pdf/CUPS-PDF_opt.ppd',
    '-o', 'printer-is-shared=true',
  ]);
  const lpadmin = spawn(ad.cmd, ad.args);
  lpadmin.stderr.on('data', d => sendSse(res, 'log', d.toString().trimEnd()));
  lpadmin.on('close', code => {
    if (code !== 0) { sendSse(res, 'error', `lpadmin exited ${code}`); res.end(); return; }
    sendSse(res, 'log', `✓ ${queueName} CUPS queue created — output: /var/spool/cups-pdf/ANONYMOUS/`);
    sendSse(res, 'complete', `${queueName} printer ready`);
    res.end();
  });
}

/**
 * Install a cups-pdf PostProcessing hook that converts each PDF to XPS with
 * ghostscript (script rendered by lib/virtual-printers.js and written with
 * `tee` over stdin, so no shell expands it), register it in cups-pdf.conf,
 * then create the queue via setupPdfQueue(). Stops with an SSE error if a
 * step fails.
 */
function setupXpsQueue(queueName, res) {
  sendSse(res, 'log', '==> Configuring XPS output directory and post-processing hook...');
  let script;
  try {
    script = renderXpsHook(queueName);
  } catch (err) {
    sendSse(res, 'error', String(err.message));
    res.end();
    return;
  }
  const native = isNative();
  const tee = native
    ? { cmd: 'tee', args: [XPS_HOOK_PATH] }
    : { cmd: 'docker', args: ['exec', '-i', 'ps-cups', 'tee', XPS_HOOK_PATH] };
  const writeScript = spawn(tee.cmd, tee.args, { stdio: ['pipe', 'ignore', 'pipe'] });
  writeScript.stdin.end(script);
  writeScript.on('error', (err) => { sendSse(res, 'error', `Writing the XPS hook failed: ${err.message}`); res.end(); });
  writeScript.on('close', (code) => {
    if (code !== 0) { sendSse(res, 'error', `Writing the XPS hook failed (exit ${code})`); res.end(); return; }
    // chmod + register the hook in cups-pdf.conf (idempotent grep+append).
    const pc = execIn('ps-cups', [
      'sh', '-c',
      'chmod 0755 "$1" && { grep -q "^PostProcessing" /etc/cups/cups-pdf.conf 2>/dev/null' +
      ' || echo "PostProcessing $1" >> /etc/cups/cups-pdf.conf; }',
      'sh', XPS_HOOK_PATH,
    ]);
    const patchConf = spawn(pc.cmd, pc.args);
    patchConf.on('close', (c) => {
      if (c !== 0) { sendSse(res, 'error', `Registering the XPS hook failed (exit ${c})`); res.end(); return; }
      setupPdfQueue(queueName, res);
    });
  });
}

/**
 * Run the apt-get install tasks one after another, streaming output; ends
 * the SSE stream with `complete` or on the first failure with `error`.
 * @param {Array<{ container: string, packages: string[], label: string }>} tasks
 * @param {import('express').Response} res
 */
function runTasks(tasks, res) {
  let idx = 0;
  function next() {
    if (idx >= tasks.length) {
      sendSse(res, 'complete', 'Driver installation complete');
      res.end();
      return;
    }
    const { container, packages, label } = tasks[idx++];
    const target = isNative() ? 'host' : container;
    sendSse(res, 'log', `==> Installing ${label} (${packages.join(' ')}) on ${target}...`);
    const inst = execIn(container, [
      'apt-get', 'install', '-y', '--no-install-recommends', ...packages,
    ]);
    const child = spawn(inst.cmd, inst.args,
      { env: { ...process.env, DEBIAN_FRONTEND: 'noninteractive' } });
    child.stdout.on('data', d => sendSse(res, 'log', d.toString().trimEnd()));
    child.stderr.on('data', d => sendSse(res, 'log', d.toString().trimEnd()));
    child.on('error', err => {
      sendSse(res, 'error', `Spawn error: ${err.message}`);
      res.end();
    });
    child.on('close', code => {
      if (code !== 0) {
        sendSse(res, 'error', `apt-get exited ${code} — check container logs`);
        res.end();
        return;
      }
      sendSse(res, 'log', `✓ ${label} installed`);
      next();
    });
  }
  next();
}

// Persist installed packages into wizard state so Review & Build can bake them in
function persistExtraPackages(printPkgs) {
  if (!printPkgs.length) return;
  try {
    const state = loadState();
    const existing = (state.config.CUPS_EXTRA_PACKAGES || '').trim();
    const merged   = [...new Set([...existing.split(' ').filter(Boolean), ...printPkgs])].join(' ');
    state.config.CUPS_EXTRA_PACKAGES = merged;
    saveState(state);
  } catch { /* non-fatal */ }
}

/**
 * Map wizard provider names to rclone backend types and remote names.
 */
const PROVIDER_TYPE = { dropbox: 'dropbox', gdrive: 'drive', onedrive: 'onedrive', s3: 's3' };
const PROVIDER_REMOTE = { dropbox: 'dropbox', gdrive: 'gdrive', onedrive: 'onedrive', s3: 's3' };

/**
 * POST /api/v1/wizard/rclone-auth — create the rclone remote from a pasted
 * OAuth token (JSON from `rclone authorize`) or S3 keys.
 * Body: `{ provider: 'dropbox'|'gdrive'|'onedrive'|'s3', token?,
 *          s3Config?: { accessKeyId, secretAccessKey, region? } }`
 * The remote is written straight into rclone's config file (0600, atomic;
 * lib/rclone-config.js) — credentials never appear on a command line.
 * @returns 200 `{ ok: true, remote }`; 400 missing/invalid input; 500 if
 *          the config can't be written or rclone doesn't list the remote.
 */
router.post('/rclone-auth', (req, res) => {
  const { provider, token, s3Config } = req.body || {};
  if (!provider) return res.status(400).json({ error: 'provider required' });
  const rcloneType = PROVIDER_TYPE[provider];
  const remoteName = PROVIDER_REMOTE[provider];
  if (!rcloneType) return res.status(400).json({ error: `Unknown provider: ${provider}` });

  let fields;
  try {
    if (provider === 's3') {
      const { accessKeyId = '', secretAccessKey = '', region = 'us-east-1' } = s3Config || {};
      if (!accessKeyId || !secretAccessKey) {
        return res.status(400).json({ error: 'accessKeyId and secretAccessKey required for S3' });
      }
      if (!/^[a-z0-9-]{2,32}$/.test(String(region))) return res.status(400).json({ error: 'invalid region' });
      fields = {
        type: 's3', provider: 'AWS',
        access_key_id: String(accessKeyId), secret_access_key: String(secretAccessKey), region: String(region),
      };
    } else {
      if (!token) return res.status(400).json({ error: 'token required for OAuth providers' });
      fields = { type: rcloneType, token: normaliseToken(token) };
    }
  } catch (err) {
    return res.status(400).json({ error: String(err.message) });
  }

  try {
    writeRemote(remoteName, fields);
  } catch (err) {
    return res.status(String(err.message).startsWith('invalid') ? 400 : 500)
      .json({ error: 'Could not write the rclone config', detail: String(err.message) });
  }
  // Verify rclone sees it (argv has no secrets). Missing rclone is non-fatal.
  try {
    const remotes = execFileSync('rclone', ['listremotes'], { timeout: 5000, encoding: 'utf8' });
    if (!remotes.includes(`${remoteName}:`)) {
      return res.status(500).json({ error: 'Remote was not picked up by rclone' });
    }
  } catch { /* rclone not installed here (e.g. tests) or listremotes failed */ }
  return res.json({ ok: true, remote: remoteName });
});


/**
 * POST /api/v1/wizard/build — final step (SSE).
 * Body: `{ config?: Record<string, string> }` — merged into the env file via
 * mergeEnv() (ALLOWED_SETTINGS keys only) before the stream starts.
 * Native mode: just marks the wizard completed (services pick up settings
 * on restart). Docker mode: `docker compose up -d --no-recreate`, then marks
 * completed on exit 0.
 * @returns 500 JSON `{ error, detail }` if the env file can't be written;
 *          otherwise an SSE stream of log/error/complete frames.
 */
router.post('/build', (req, res) => {
  const { config } = req.body || {};
  // Single source of truth for this path lives in lib/env.js now — it used
  // to be computed independently in three places and two of them (this one
  // was fine; server/index.js and lib/env.js itself were not) had drifted
  // to always default to the Docker path even in native mode.
  const dotenvPath  = DOTENV_PATH;
  const composeFile = process.env.COMPOSE_FILE || '/config/docker-compose.yml';

  if (config) {
    try {
      mergeEnv(dotenvPath, config);
    } catch (err) {
      return res.status(500).json({ error: 'Failed to write .env', detail: String(err.message) });
    }
  }

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  sendSse(res, 'log', '==> Writing configuration...');

  // Native LXC: services are installed and managed by scripts/proxmox/install.sh.
  // The wizard's job at this point is just to persist the .env — no rebuild step.
  if (isNative()) {
    sendSse(res, 'log', '==> Native deployment — settings will take effect on next service restart.');
    sendSse(res, 'log', `    Config written to ${dotenvPath}`);
    sendSse(res, 'log', '    Run `systemctl restart printershare-portal` (or use Settings → Services) to apply.');
    const state = loadState();
    state.completed = true;
    saveState(state);
    sendSse(res, 'complete', 'Setup complete! Restart services from the Services page to apply all settings.');
    res.end();
    return;
  }

  sendSse(res, 'log', '==> Applying settings (ensuring all services are up)...');

  // Use --no-recreate so running containers (including nginx which proxies
  // this SSE connection) are never stopped during the wizard run.
  // Settings written to .env will take effect on next manual restart.
  const child = spawn('docker', [
    'compose', '-f', composeFile, '--env-file', dotenvPath,
    '-p', 'printershare', 'up', '-d', '--no-recreate',
  ], { env: { ...process.env, DOCKER_PROGRESS: 'plain' } });

  child.stdout.on('data', d => sendSse(res, 'log', d.toString().trimEnd()));
  child.stderr.on('data', d => sendSse(res, 'log', d.toString().trimEnd()));

  child.on('error', err => {
    sendSse(res, 'error', `Spawn error: ${err.message}`);
    res.end();
  });

  child.on('close', (code, signal) => {
    if (code === 0) {
      const state = loadState();
      state.completed = true;
      saveState(state);
      sendSse(res, 'complete', 'Setup complete! Restart services from the Services page to apply all settings.');
    } else {
      sendSse(res, 'error', `Build failed (exit ${code ?? signal})`);
    }
    res.end();
  });

  // Do NOT kill child when client disconnects — docker compose must finish
  // writing .env changes even if the browser tab is closed mid-flight.
});

// POST /api/v1/wizard/reset — back to step 0 with empty config (the env
// file is left untouched). Returns 200 { ok: true }.
router.post('/reset', (_req, res) => {
  saveState({ step: 0, completed: false, config: {} });
  res.json({ ok: true });
});

module.exports = router;
