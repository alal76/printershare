// Beta test version v1.3.0
'use strict';

/**
 * @module server/routes/print
 * @description "Print from the browser" backend, mounted at /api/v1/printer
 * (session auth required via app.js): queue status, printer list, file
 * upload + print, and job cancel.
 *
 * Uploaded files are spooled to os.tmpdir() by multer and deleted right
 * after `lp` accepts (or rejects) them. All CUPS commands are argv-only
 * spawns; job ids are regex-validated before reaching `cancel`.
 */

const router = require('express').Router();
const multer = require('multer');
const path   = require('node:path');
const fs     = require('node:fs');
const os     = require('node:os');
const { spawnSync } = require('node:child_process');
const { isNative } = require('../lib/deployment');

// Reported back to the UI only (for display / client setup hints); the CLI
// tools themselves locate CUPS via their own configuration.
const CUPS_HOST = process.env.CUPS_HOST || (isNative() ? '127.0.0.1' : 'host.docker.internal');
const CUPS_PORT = Number.parseInt(process.env.CUPS_PORT || '631', 10);

/**
 * Run a command synchronously (argv-only, no shell) and return trimmed stdout.
 * @param {string} command
 * @param {string[]} args
 * @param {number} [timeout] ms
 * @returns {string}
 * @throws {Error} with stderr/stdout text on non-zero exit or timeout
 */
function run(command, args, timeout = 5000) {
  const result = spawnSync(command, args, {
    encoding: 'utf8',
    timeout,
  });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || `${command} exited with ${result.status}`);
  }
  return result.stdout.trim();
}

/**
 * Parse one `lpstat -W …` line into a job object (same format as
 * routes/jobs.js). A trailing completed/aborted/canceled word overrides
 * `defaultState`.
 * @param {string} line
 * @param {string} defaultState
 * @returns {null | { id: string, name: string, state: string, size: number, created: string }}
 */
function parsePrintLine(line, defaultState) {
  const m = /^(\S+)-(\d+)\s+\S+\s+(\d+)\s+(.+?)(?:\s+(completed|aborted|canceled))?$/.exec(line.trim());
  if (!m) return null;

  let state = defaultState;
  const stateWord = (m[5] || '').toLowerCase();
  if (stateWord === 'aborted')   state = 'failed';
  if (stateWord === 'canceled')  state = 'canceled';
  if (stateWord === 'completed') state = 'completed';

  return {
    id:      `${m[1]}-${m[2]}`,
    name:    `${m[1]} #${m[2]}`,
    state,
    size:    Number.parseInt(m[3], 10) || 0,
    created: m[4].trim(),
  };
}

/**
 * Active jobs first, then recently completed ones (de-duplicated by id).
 * lpstat failures are swallowed so a CUPS hiccup shows an empty queue.
 * @returns {Array<object>}
 */
function parseQueue() {
  // Query both active (not-completed) and recent completed jobs
  const activeOut    = (() => { try { return run('lpstat', ['-W', 'not-completed'], 5000); } catch { return ''; } })();
  const completedOut = (() => { try { return run('lpstat', ['-W', 'completed'],     5000); } catch { return ''; } })();

  const jobs = [];

  for (const line of (activeOut    ? activeOut.split('\n')    : [])) {
    const job = parsePrintLine(line, 'processing');
    if (job) jobs.push(job);
  }
  for (const line of (completedOut ? completedOut.split('\n') : [])) {
    const job = parsePrintLine(line, 'completed');
    if (job && !jobs.some(j => j.id === job.id)) jobs.push(job);
  }

  return jobs;
}

/**
 * Scheduler state from `lpstat -r`.
 * @returns {'ok'|'error'}
 * @throws {Error} if lpstat itself fails (handled by the /queue route)
 */
function parsePrinterState() {
  const out = run('lpstat', ['-r'], 3000);
  return out.toLowerCase().includes('is running') ? 'ok' : 'error';
}

// Upload handling: files land in the OS temp dir under a server-generated
// name (only the original extension is kept, so the client can't choose the
// path), max 100 MB. Disallowed MIME types are silently dropped by
// fileFilter, which leaves req.file undefined → the route answers 400.
// Note the MIME type is client-declared; CUPS' own filters reject content
// they can't convert.
const upload = multer({
  storage: multer.diskStorage({
    destination: os.tmpdir(),
    filename: (_req, file, cb) => cb(null, `print_${Date.now()}${path.extname(file.originalname)}`),
  }),
  limits: { fileSize: 100 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['application/pdf', 'image/jpeg', 'image/png', 'image/tiff'];
    cb(null, allowed.includes(file.mimetype));
  },
});

/**
 * GET /api/v1/printer/queue — CUPS queue and scheduler state
 * @returns 200 `{ status: 'ok'|'error', jobs, host, port }`; on failure still
 *          200 with `{ status: 'error', message, jobs: [] }` so the UI can
 *          render a "CUPS unavailable" state instead of an error toast.
 */
router.get('/queue', async (_req, res) => {
  try {
    const status = parsePrinterState();
    const jobs = parseQueue();
    res.json({ status, jobs, host: CUPS_HOST, port: CUPS_PORT });
  } catch (err) {
    res.json({ status: 'error', message: String(err.message), jobs: [] });
  }
});

/**
 * GET /api/v1/printer/printers — list CUPS printers
 * @returns 200 `{ printers: [{ name, state, uri }] }` (empty if CUPS is
 *          down); 500 `{error}` on unexpected failure.
 */
router.get('/printers', async (_req, res) => {
  try {
    const { listPrinters } = require('../services/cups-client');
    const printers = await listPrinters();
    res.json({ printers });
  } catch (err) {
    res.status(500).json({ error: String(err.message) });
  }
});

/**
 * POST /api/v1/printer/print — upload + print (multipart/form-data)
 *
 * Fields: `file` (PDF/JPEG/PNG/TIFF, ≤100 MB), `printer` (CUPS queue name;
 * defaults to the literal "default"), `copies`, `color` ('mono'|'color'|'auto').
 * @returns 200 `{ ok: true, jobId }`; 400 if no/unsupported file;
 *          500 `{error}` if `lp` fails (e.g. unknown queue). The temp file is
 *          always removed in `finally`.
 */
router.post('/print', upload.single('file'), async (req, res) => {
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded or unsupported type (PDF/JPEG/PNG only)' });
  }

  const body = req.body ?? {};
  const printer = body.printer || 'default';

  try {
    const { printFile } = require('../services/cups-client');
    const jobId = await printFile(req.file.path, printer, {
      copies: body.copies || '1',
      color:  body.color  || 'auto',
    });
    res.json({ ok: true, jobId });
  } catch (err) {
    res.status(500).json({ error: String(err.message) });
  } finally {
    // Clean up temp file
    try { fs.unlinkSync(req.file.path); } catch { /* ignore */ }
  }
});

/**
 * DELETE /api/v1/printer/jobs/:id  — cancel a CUPS print job
 * @param {string} req.params.id job id "<queue>-<n>"; validated against
 *        /^[\w.-]+-\d+$/ so it can't be mistaken for a `cancel` option
 * @returns 200 `{ ok: true }`; 400 invalid id; 500 `{error}` (truncated to
 *          400 chars) if `cancel` fails.
 */
router.delete('/jobs/:id', (req, res) => {
  const { id } = req.params;
  // id must be in the form "printername-123" — reject anything else to prevent injection
  if (!/^[\w.-]+-\d+$/.test(id)) {
    return res.status(400).json({ error: 'Invalid job ID' });
  }
  try {
    run('cancel', [id], 5_000);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: String(err.message).slice(0, 400) });
  }
});

module.exports = router;
