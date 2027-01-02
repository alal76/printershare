// Beta test version v1.3.0
'use strict';

/**
 * @module server/routes/scans
 * @description Scan file management and scan execution, mounted at
 * /api/v1/scans (session auth required via app.js).
 *
 *   GET    /context        active scanner + its capabilities (from scanservjs)
 *   POST   /run            run a scan via scanservjs under the USB device lock;
 *                          `presetId` and/or `processing` queue post-processing
 *   POST   /combine        merge PDFs with pdfunite
 *   POST   /duplex         interleave a fronts PDF and a (reversed) backs PDF
 *   POST   /process        queue OCR / clean-up / blank removal for a saved scan
 *   GET    /jobs           recent post-processing jobs
 *   GET    /capabilities   which post-processing tools are installed
 *   GET    /presets        scan presets;  POST /presets, PUT|DELETE /presets/:id
 *   GET    /buttons        scanner-button config + rendered scanbd config
 *   PUT    /buttons        save it;  GET /buttons/detect  buttons the device reports
 *   GET    /               list files in SCANS_PATH (newest first, ≤100)
 *   GET    /:filename      download/view a file
 *   DELETE /:filename      delete a file
 *
 * Scanning itself is delegated to scanservjs (HTTP API); this module adds
 * default-scanner selection, option coercion and CUPS/SANE USB hand-off
 * (lib/device-lock). Post-processing runs in the job queue (lib/scan-jobs,
 * lib/scan-processing), never in the request. Every client-supplied filename
 * goes through safeName() before touching the filesystem.
 */

const router = require('express').Router();
const fs     = require('node:fs');
const path   = require('node:path');
const { spawn }  = require('node:child_process');
const mime   = require('mime-types');
const { withScanLock } = require('../lib/device-lock');
const { isNative } = require('../lib/deployment');
const { getDefaultScanner } = require('../lib/scanner-prefs');
const { ensureAwakeForScanDevice } = require('../lib/device-wake');
const processing = require('../lib/scan-processing');
const presets = require('../lib/scan-presets');
const buttons = require('../lib/scanner-buttons');
const { getQueue } = require('../lib/scan-jobs');
const { scanCmd } = require('../lib/deployment');

const SCANS_PATH  = process.env.SCANS_PATH || '/scans';
const SCANSERVJS_URL = process.env.SCANSERVJS_URL || (isNative() ? 'http://127.0.0.1:8080' : 'http://ps-scanservjs:8080');

const MAX_PREVIEW = 100; // max files to list

// NOTE on route order: the fixed GET paths (/context, /jobs, /capabilities,
// /presets, /buttons) are registered before GET /:filename; the POST/PUT
// routes never collide with it. A scan file can't be named like them because
// scan names always carry an extension.

/** Safe basename — strip any path traversal */
// Spaces are allowed: scanservjs names its output "scan_YYYY-MM-DD HH.MM.SS.pdf",
// so mapping them to "_" made every download/delete of a real scan 404.
// path.basename() already strips any directory component (no traversal).
/**
 * @param {string} name client-supplied file name
 * @returns {string} basename with anything outside [A-Za-z0-9._ -] replaced
 *          by "_". Results are always joined under SCANS_PATH, so even a
 *          leading "-" can't be read as a CLI option by pdfunite (the path
 *          is absolute).
 */
function safeName(name) {
  return path.basename(name).replaceAll(/[^a-zA-Z0-9._ -]/g, '_');
}

/**
 * GET /api/v1/scans/context — return scanner device capabilities from scanservjs
 * Picks the remembered default scanner (lib/scanner-prefs) if scanservjs
 * still lists it, else the first device.
 * @returns 200 `{ device: { id, name, features, settings } | null }`;
 *          502 if scanservjs answers non-2xx; 500 if it's unreachable.
 */
router.get('/context', async (_req, res) => {
  try {
    const r = await fetch(`${SCANSERVJS_URL}/api/v1/context`);
    if (!r.ok) return res.status(502).json({ error: 'Scanner unavailable', device: null });
    const ctx = await r.json();
    const preferred = getDefaultScanner();
    const device = (preferred && ctx.devices?.find(d => d.id === preferred)) || ctx.devices?.[0] || null;
    res.json({
      device: device ? {
        id:       device.id,
        name:     device.name,
        features: device.features ?? {},
        settings: device.settings ?? {},
      } : null,
    });
  } catch (err) {
    res.status(500).json({ error: String(err.message), device: null });
  }
});

/**
 * POST /api/v1/scans/combine — merge multiple single-page PDFs into one using pdfunite
 * Body: `{ files: string[], outputName?: string, deleteAfter?: boolean }`
 * Inputs and output are sanitised with safeName() and confined to
 * SCANS_PATH; pdfunite is spawned argv-only. An existing file with the same
 * output name is overwritten. Sources are deleted only if `deleteAfter` is
 * strictly `true` and the merge succeeded.
 * @returns 200 `{ ok: true, name }`; 400 no files; 404 a source is missing;
 *          500 pdfunite failed (stderr ≤300 chars).
 */
router.post('/combine', (req, res) => {
  const { files, outputName, deleteAfter } = req.body ?? {};
  if (!Array.isArray(files) || files.length === 0) {
    return res.status(400).json({ error: 'No files specified' });
  }
  const safePaths = files.map(f => path.join(SCANS_PATH, safeName(f)));
  for (const p of safePaths) {
    if (!fs.existsSync(p)) return res.status(404).json({ error: `Not found: ${path.basename(p)}` });
  }
  const rawName = String(outputName || `scan-multipage-${Date.now()}`);
  const outName = safeName(rawName).replace(/\.[^.]*$/, '') + '.pdf';
  const outPath = path.join(SCANS_PATH, outName);

  const child = spawn('pdfunite', [...safePaths, outPath], { stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', d => { stderr += String(d); });
  child.on('close', code => {
    if (code !== 0) return res.status(500).json({ error: `Combine failed: ${stderr.slice(0, 300)}` });
    if (deleteAfter === true) {
      for (const p of safePaths) { try { fs.unlinkSync(p); } catch { /* best effort */ } }
    }
    res.json({ ok: true, name: outName });
  });
});

/**
 * GET /api/v1/scans — list files
 * Regular files only (no recursion), newest first, capped at MAX_PREVIEW.
 * @returns 200 `{ files: [{ name, size, date, mimeType, url }] }` (empty if
 *          SCANS_PATH doesn't exist); 500 on read errors.
 */
router.get('/', (_req, res) => {
  try {
    if (!fs.existsSync(SCANS_PATH)) return res.json({ files: [] });
    const entries = fs.readdirSync(SCANS_PATH, { withFileTypes: true })
      // Dot-files are in-progress post-processing outputs (lib/scan-processing).
      .filter(e => e.isFile() && !e.name.startsWith('.'))
      .map(e => {
        const full = path.join(SCANS_PATH, e.name);
        const stat = fs.statSync(full);
        return {
          name:      e.name,
          size:      stat.size,
          date:      stat.mtime.toISOString(),
          mimeType:  mime.lookup(e.name) || 'application/octet-stream',
          url:       `/api/v1/scans/${encodeURIComponent(e.name)}`,
        };
      })
      .sort((a, b) => new Date(b.date) - new Date(a.date))
      .slice(0, MAX_PREVIEW);
    res.json({ files: entries });
  } catch (err) {
    res.status(500).json({ error: String(err.message) });
  }
});

/**
 * Coerce a user-friendly param value (e.g. `mode: "Color"`) to one of the
 * options actually advertised by the device's SANE backend. Backends use
 * inconsistent labels — generic SANE returns "Color"/"Gray"/"Lineart",
 * while Samsung's smfp backend returns "Color - 16 Million Colors" /
 * "Grayscale - 256 Levels" / "Black and White - Line Art". The portal
 * frontend stays simple and the coercion handles the variants.
 *
 * Matches by lowercase prefix / substring against the option labels;
 * returns the original value if no option list is available (e.g. for
 * numeric/range features) or no match is found.
 *
 * @param {string} requested
 * @param {{options?: string[]}} feature
 * @returns {string} an advertised option label, or `requested` unchanged
 */
function coerceOption(requested, feature) {
  if (!feature || !Array.isArray(feature.options) || feature.options.length === 0) return requested;
  if (feature.options.includes(requested)) return requested;
  const needle = String(requested).toLowerCase();
  const tokens = needle.split(/[\s-]+/).filter(Boolean);
  const match = feature.options.find(opt => {
    const lo = String(opt).toLowerCase();
    return tokens.every(t => lo.includes(t));
  })
    ?? feature.options.find(opt => String(opt).toLowerCase().startsWith(needle));
  return match ?? requested;
}

/**
 * Walk `params` and substitute each value with the device-specific
 * equivalent advertised in `device.features`. scanservjs's feature map
 * is keyed by SANE option name (`--mode`, `--source`, `--resolution`),
 * which we map from the request-param keys (`mode`, `source`, `resolution`).
 *
 * @param {Record<string, unknown>} params
 * @param {{features?: Record<string, {options?: string[]}>}} device
 * @returns {Record<string, unknown>} a shallow copy with coerced values
 */
function coerceParams(params, device) {
  if (!device?.features) return params;
  const map = { mode: '--mode', source: '--source', resolution: '--resolution' };
  const out = { ...params };
  for (const [k, saneKey] of Object.entries(map)) {
    if (out[k] != null && device.features[saneKey]) {
      out[k] = coerceOption(out[k], device.features[saneKey]);
    }
  }
  return out;
}

/**
 * Name of the saved file in a scanservjs /api/v1/scan response (v3 answers
 * with the FileInfo itself; some builds wrap it in `{ file }`).
 * @returns {string} basename, or '' when the response has none
 */
function scannedFileName(body) {
  const name = body?.file?.name ?? body?.name ?? '';
  return typeof name === 'string' ? path.basename(name) : '';
}

/**
 * Run one scan through scanservjs under the device lock.
 *
 * Acquires the device lock so CUPS releases the USB interface, forwards the
 * request to scanservjs, then returns the device to CUPS. Concurrent scans
 * serialize behind the same lock; a print job in flight blocks the scan
 * until the print finishes (cupsdisable -h waits for active jobs).
 *
 * If `params.deviceId` is missing, /context is fetched (under the lock, so
 * SANE can see the device after CUPS released it) and `preferredDevice`, the
 * remembered default or the first device is used, with the params coerced
 * to the labels that device advertises. A missing `pipeline` falls back to
 * the device's default pipeline.
 *
 * @param {object} userPayload scanservjs scan request `{ params, pipeline?, filters?, batch?, index? }`
 * @param {{ preferredDevice?: string }} [opts]
 * @returns {Promise<{ status: number, body: object }>} scanservjs' status and
 *          JSON body (non-JSON wrapped as `{ raw }`); 503 when /context
 *          fails; 404 when no scanner is detected
 */
async function runScan(userPayload, opts = {}) {
  return withScanLock(async () => {
    let payload = userPayload;
    if (!userPayload?.params?.deviceId) {
      const ctxRes = await fetch(`${SCANSERVJS_URL}/api/v1/context`);
      if (!ctxRes.ok) {
        return { status: 503, body: { error: 'scanservjs context unavailable' } };
      }
      const ctx = await ctxRes.json();
      const preferred = opts.preferredDevice || getDefaultScanner();
      const device = (preferred && ctx.devices?.find(d => d.id === preferred)) || ctx.devices?.[0];
      if (!device) {
        return { status: 404, body: { error: 'No scanner detected' } };
      }
      payload = {
        ...userPayload,
        params: { ...coerceParams(userPayload.params || {}, device), deviceId: device.id },
        pipeline: userPayload.pipeline || device.settings?.pipeline?.default,
        filters:  userPayload.filters  ?? [],
        batch:    userPayload.batch    ?? 'none',
        index:    userPayload.index    ?? 1,
      };
    }

    // Best-effort: resume the scanner from USB autosuspend before
    // submitting, so the job doesn't sit stuck waiting on a sleeping device.
    ensureAwakeForScanDevice(payload.params?.deviceId);

    const upstream = await fetch(`${SCANSERVJS_URL}/api/v1/scan`, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload),
    });
    const text = await upstream.text();
    let body;
    try { body = JSON.parse(text); } catch { body = { raw: text }; }
    return { status: upstream.status, body };
  });
}

// ── Post-processing queue ──────────────────────────────────────────────────

/**
 * Move (same filesystem) or copy+delete a finished scan into a destination
 * directory. Existing names get a numeric suffix rather than being overwritten.
 * @returns {string} the new absolute path
 */
function deliver(file, dir) {
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(file);
  const stem = path.basename(file, ext);
  let target = path.join(dir, path.basename(file));
  for (let i = 2; fs.existsSync(target); i++) target = path.join(dir, `${stem}-${i}${ext}`);
  try {
    fs.renameSync(file, target);
  } catch (e) {
    if (e.code !== 'EXDEV') throw e;
    fs.copyFileSync(file, target);
    fs.unlinkSync(file);
  }
  return target;
}

/**
 * Queue worker: process the scan, then deliver it to the job's destination
 * (button scans). Delivery happens even if processing failed (the original
 * is then delivered unchanged) and the processing error is re-thrown so the
 * job is reported as failed.
 */
async function processJob(job, { signal }) {
  const full = path.join(SCANS_PATH, safeName(job.file));
  if (!fs.existsSync(full)) throw new Error('scan file no longer exists');
  let result = { status: 'skipped', steps: [], removedPages: [], warnings: [] };
  let failure = null;
  if (processing.wantsProcessing(job.options)) {
    try { result = await processing.processFile(full, job.options, { signal }); } catch (e) { failure = e; }
  }
  if (job.destination?.dir) {
    const target = deliver(full, job.destination.dir);
    result.output = path.relative(SCANS_PATH, target).startsWith('..') ? job.destination.label : path.relative(SCANS_PATH, target);
    if (result.status === 'skipped' && !failure) result.status = 'done';
    result.steps = [...(result.steps || []), 'deliver'];
  }
  if (failure) throw failure;
  return result;
}

/** The process-wide queue (lazily created with processJob as worker). */
function queue() { return getQueue(processJob); }

/**
 * Queue post-processing for a saved scan if anything is requested.
 * @param {string} file basename in SCANS_PATH
 * @param {object} options processing options
 * @param {{ source?: string, destination?: { dir: string, label: string } | null }} [extra]
 * @returns {object|null} the queued job, or null when nothing was requested
 */
function enqueueProcessing(file, options, extra = {}) {
  const opts = processing.normaliseOptions(options || {});
  if (!processing.wantsProcessing(opts) && !extra.destination) return null;
  return queue().enqueue({ file: safeName(file), options: opts, source: extra.source || 'ui', destination: extra.destination || null });
}

/**
 * POST /api/v1/scans/run
 * Body: a scanservjs scan request `{ params: { deviceId?, mode, source,
 * resolution, ... }, pipeline?, filters?, batch?, index? }`, optionally with
 *   - `presetId`: build params/pipeline/batch and processing from a preset
 *     (explicit `params`/`pipeline` in the body win);
 *   - `processing`: `{ ocr, deskew, rotate, removeBlank, blankThreshold }`.
 * The scan itself runs in the request (under the device lock); processing
 * is only queued.
 *
 * @returns scanservjs' own status + JSON body, plus `job` when
 *          post-processing was queued; 404 unknown preset or no scanner;
 *          503 if /context fails; 500 on network errors. The payload is
 *          forwarded to scanservjs (it validates its own parameters); it
 *          never reaches a shell here.
 */
router.post('/run', async (req, res) => {
  try {
    const { presetId, processing: procOpts, ...rest } = req.body ?? {};
    let payload = rest;
    let proc = procOpts;
    if (presetId !== undefined) {
      const preset = presets.getPreset(String(presetId));
      if (!preset) return res.status(404).json({ error: 'Unknown preset' });
      const fromPreset = presets.scanRequestFromPreset(preset);
      payload = { ...fromPreset.request, ...rest, params: { ...fromPreset.request.params, ...(rest.params || {}) } };
      proc = procOpts ?? fromPreset.processing;
    }
    const result = await runScan(payload);
    const body = result.body && typeof result.body === 'object' ? { ...result.body } : { raw: result.body };
    const name = scannedFileName(body);
    if (result.status < 300 && name && proc) {
      const job = enqueueProcessing(name, proc);
      if (job) body.job = { id: job.id, status: job.status };
    }
    return res.status(result.status).json(body);
  } catch (err) {
    return res.status(500).json({ error: String(err.message).slice(0, 300) });
  }
});

/**
 * POST /api/v1/scans/process — queue processing for an existing scan.
 * Body: `{ file, processing: { ocr, deskew, rotate, removeBlank, blankThreshold } }`
 * @returns 202 `{ job }`; 400 nothing requested; 404 file missing
 */
router.post('/process', (req, res) => {
  const { file, processing: procOpts } = req.body ?? {};
  if (typeof file !== 'string' || !file) return res.status(400).json({ error: 'file is required' });
  const name = safeName(file);
  if (!fs.existsSync(path.join(SCANS_PATH, name))) return res.status(404).json({ error: 'Not found' });
  const job = enqueueProcessing(name, procOpts);
  if (!job) return res.status(400).json({ error: 'Choose OCR, clean-up or blank-page removal' });
  return res.status(202).json({ job });
});

/**
 * GET /api/v1/scans/jobs — recent post-processing jobs, newest first.
 * @returns 200 `{ jobs: [{ id, file, status, steps, removedPages, warnings, error, ... }] }`
 */
router.get('/jobs', (_req, res) => {
  res.json({ jobs: queue().list().map(({ destination, ...j }) => ({ ...j, destination: destination?.label ?? null })) });
});

/**
 * GET /api/v1/scans/capabilities — installed post-processing tools.
 * @returns 200 `{ ocr, blank, duplex, languages, defaultLanguages, ... }`
 */
router.get('/capabilities', async (_req, res) => {
  const tools = await processing.detectTools();
  res.json({ ...tools, defaultLanguages: processing.ocrLanguages() });
});

/**
 * POST /api/v1/scans/duplex — two-pass duplex with a single-sided ADF.
 * Body: `{ fronts, backs, outputName? }` (PDF names in SCANS_PATH). The
 * backs were scanned after flipping the stack, so they are reversed when
 * interleaved. The sources are kept (the UI deletes them on "Keep", or
 * deletes the result on "Undo").
 * @returns 200 `{ name, pages, order }`; 400 bad input or unequal page counts
 *          (`{ error, fronts, backs }`); 404 a source is missing; 503 qpdf
 *          not installed; 500 qpdf failed
 */
router.post('/duplex', async (req, res) => {
  const { fronts, backs, outputName } = req.body ?? {};
  if (typeof fronts !== 'string' || typeof backs !== 'string' || !fronts || !backs) {
    return res.status(400).json({ error: 'fronts and backs are required' });
  }
  const f = path.join(SCANS_PATH, safeName(fronts));
  const b = path.join(SCANS_PATH, safeName(backs));
  if (f === b) return res.status(400).json({ error: 'fronts and backs must be different scans' });
  for (const p of [f, b]) {
    if (!p.toLowerCase().endsWith('.pdf')) return res.status(400).json({ error: 'Duplex needs PDF scans' });
    if (!fs.existsSync(p)) return res.status(404).json({ error: `Not found: ${path.basename(p)}` });
  }
  const tools = await processing.detectTools();
  if (!tools.duplex) return res.status(503).json({ error: 'qpdf is not installed' });
  const stem = safeName(String(outputName || `scan-duplex-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}`)).replace(/\.[^.]*$/, '');
  let outName = `${stem}.pdf`;
  for (let i = 2; fs.existsSync(path.join(SCANS_PATH, outName)); i++) outName = `${stem}-${i}.pdf`;
  const tmp = path.join(SCANS_PATH, `.${outName}.processing`);
  try {
    const r = await processing.interleaveDuplex(f, b, tmp, { signal: AbortSignal.timeout(120_000) });
    fs.renameSync(tmp, path.join(SCANS_PATH, outName));
    return res.json({ name: outName, pages: r.pages, order: r.order });
  } catch (err) {
    fs.rmSync(tmp, { force: true });
    if (err instanceof processing.DuplexCountError) {
      return res.status(400).json({ error: err.message, fronts: err.fronts, backs: err.backs });
    }
    return res.status(500).json({ error: String(err.message).slice(0, 300) });
  }
});

// ── Presets ────────────────────────────────────────────────────────────────

/** GET /api/v1/scans/presets → `{ presets, options }` (options = allowed values for the editor). */
router.get('/presets', (_req, res) => {
  res.json({
    presets: presets.listPresets(),
    options: {
      resolutions: presets.RESOLUTIONS, modes: presets.MODES, formats: presets.FORMATS,
      qualities: presets.QUALITIES, sources: presets.SOURCES, maxCustom: presets.MAX_CUSTOM,
    },
  });
});

/** POST /api/v1/scans/presets — create a custom preset. @returns 201 `{ preset }`; 400 `{ error, errors }` */
router.post('/presets', (req, res) => {
  const r = presets.createPreset(req.body ?? {});
  if (!r.ok) return res.status(400).json({ error: r.errors.join('; '), errors: r.errors });
  return res.status(201).json({ preset: r.preset });
});

/** PUT /api/v1/scans/presets/:id — edit (partial). @returns 200 `{ preset }`; 400; 404 */
router.put('/presets/:id', (req, res) => {
  const r = presets.updatePreset(req.params.id, req.body ?? {});
  if (!r.ok) return res.status(r.notFound ? 404 : 400).json({ error: r.errors.join('; '), errors: r.errors });
  return res.json({ preset: r.preset });
});

/** DELETE /api/v1/scans/presets/:id — delete a custom preset / reset a built-in. @returns 200 `{ ok, reset }`; 404 */
router.delete('/presets/:id', (req, res) => {
  const r = presets.deletePreset(req.params.id);
  if (!r.ok) return res.status(404).json({ error: 'preset not found' });
  return res.json({ ok: true, reset: Boolean(r.reset) });
});

// ── Scanner buttons ────────────────────────────────────────────────────────

/** Validation context for button configs. */
function buttonCtx() {
  return { presetIds: presets.listPresets().map(p => p.id), paperlessAvailable: Boolean(process.env.PAPERLESS_CONSUME_DIR) };
}

/**
 * GET /api/v1/scans/buttons — config, the rendered scanbd section and the
 * install hints. The token is never returned (the script reads the file).
 * @returns 200 `{ config, scanbdConfig, tokenFile, script, paperlessAvailable, native }`
 */
router.get('/buttons', (_req, res) => {
  const config = buttons.readConfig();
  buttons.ensureToken();
  res.json({
    config,
    scanbdConfig: buttons.renderScanbdConfig(config, { presets: presets.listPresets() }),
    tokenFile: path.join(process.env.PORTAL_DATA_DIR || '/app/data', 'scanner-button.token'),
    script: buttons.DEFAULT_SCRIPT,
    paperlessAvailable: buttonCtx().paperlessAvailable,
    native: isNative(),
  });
});

/** PUT /api/v1/scans/buttons — save the mapping. @returns 200 `{ config, scanbdConfig }`; 400 `{ error, errors }` */
router.put('/buttons', (req, res) => {
  const v = buttons.validateConfig(req.body ?? {}, buttonCtx());
  if (!v.ok) return res.status(400).json({ error: v.errors.join('; '), errors: v.errors });
  buttons.writeConfig(v.config);
  return res.json({ config: v.config, scanbdConfig: buttons.renderScanbdConfig(v.config, { presets: presets.listPresets() }) });
});

/**
 * GET /api/v1/scans/buttons/detect — buttons the scanner reports via SANE
 * (`scanimage -d <device> -A`, under the device lock; ~5–20 s).
 * @returns 200 `{ device, buttons: [{ name, description }], supported }`;
 *          404 no scanner; 502 scanimage failed
 */
router.get('/buttons/detect', async (req, res) => {
  try {
    const result = await withScanLock(async () => {
      let device = String(req.query.device || buttons.readConfig().device || getDefaultScanner() || '');
      if (!device) {
        const ctxRes = await fetch(`${SCANSERVJS_URL}/api/v1/context`).catch(() => null);
        const ctx = ctxRes?.ok ? await ctxRes.json() : null;
        device = ctx?.devices?.[0]?.id || '';
      }
      if (!device) return { status: 404, body: { error: 'No scanner detected' } };
      const { cmd, args } = scanCmd(['scanimage', '-d', device, '-A']);
      const r = await processing.defaultRun(cmd, args, { signal: AbortSignal.timeout(30_000) });
      const found = buttons.parseSaneButtons(r.stdout);
      if (r.code !== 0 && !found.length) {
        return { status: 502, body: { error: `scanimage failed: ${String(r.stderr).trim().slice(0, 200)}`, device } };
      }
      return { status: 200, body: { device, buttons: found, supported: found.length > 0 } };
    });
    return res.status(result.status).json(result.body);
  } catch (err) {
    return res.status(502).json({ error: String(err.message).slice(0, 300) });
  }
});

/**
 * GET /api/v1/scans/:filename — download a file
 * Served `inline` so PDFs/images open in the browser preview.
 * @returns the file; 404 `{error}` if missing.
 */
router.get('/:filename', (req, res) => {
  const name = safeName(req.params.filename);
  const full = path.join(SCANS_PATH, name);
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'Not found' });
  const mimeType = mime.lookup(name) || 'application/octet-stream';
  res.setHeader('Content-Type', mimeType);
  res.setHeader('Content-Disposition', `inline; filename="${name}"`);
  res.sendFile(full);
});

/**
 * DELETE /api/v1/scans/:filename — permanently delete a scan (no trash).
 * @returns 204 on success; 404 `{error}` if missing.
 */
router.delete('/:filename', (req, res) => {
  const name = safeName(req.params.filename);
  const full = path.join(SCANS_PATH, name);
  if (!fs.existsSync(full)) return res.status(404).json({ error: 'Not found' });
  fs.unlinkSync(full);
  res.status(204).end();
});

module.exports = router;
// Shared with routes/scanner-button.js (the scanbd trigger).
module.exports.runScan = runScan;
module.exports.enqueueProcessing = enqueueProcessing;
module.exports.scannedFileName = scannedFileName;
module.exports.queue = queue;
module.exports.SCANS_PATH = SCANS_PATH;
