'use strict';

/**
 * @module lib/scan-processing
 * @description Post-processing of finished scans, run by the scan job queue
 * (lib/scan-jobs) — never in the request path:
 *
 *   1. blank-page removal  pdftoppm renders every page as a small greyscale
 *                          PGM, pages whose "ink" share is under a threshold
 *                          are dropped with qpdf (never the only page, never
 *                          every page)
 *   2. OCR / clean-up      ocrmypdf (+ tesseract): searchable text layer,
 *                          optional --deskew and --rotate-pages
 *
 * plus the duplex helper (interleave a fronts PDF and a reversed backs PDF
 * with qpdf) and tool detection for the UI.
 *
 * Safety rules:
 *   - all external tools are spawned with argv arrays (no shell);
 *   - work happens in a private temp dir; the scan is replaced only after
 *     every requested step succeeded (atomic rename in the scans dir), so a
 *     failed or timed-out OCR run leaves the original file untouched;
 *   - every command honours an AbortSignal, so the queue's timeout kills
 *     the child process.
 *
 * Environment:
 *   SCAN_OCR_LANGUAGES  tesseract languages, `+`-separated (default `eng`)
 */

const fs   = require('node:fs');
const os   = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

/** Defaults for blank detection (see isBlankPage). */
const BLANK_DEFAULTS = Object.freeze({
  /** Max share of dark pixels, in percent, for a page to count as blank. */
  thresholdPercent: 0.05,
  /** Grey level (0–255) below which a pixel counts as ink. */
  darkLevel: 128,
  /** Fraction of width/height ignored at each edge (scanner shadows, holes). */
  margin: 0.04,
  /** Render resolution for the check; low on purpose (fast, averages noise). */
  dpi: 50,
});

/** tesseract language code list, e.g. "eng" or "eng+deu". */
const LANG_RE = /^[a-z]{3}(?:_[a-z]+)?(?:\+[a-z]{3}(?:_[a-z]+)?)*$/i;

/**
 * Error raised when a command exceeds its time budget or is aborted.
 */
class ProcessTimeoutError extends Error {
  constructor(cmd) { super(`${cmd} timed out`); this.name = 'ProcessTimeoutError'; }
}

/**
 * Default command runner: spawn argv-only, collect output, honour `signal`.
 * @param {string} cmd
 * @param {string[]} args
 * @param {{ signal?: AbortSignal }} [opts]
 * @returns {Promise<{ code: number|null, stdout: string, stderr: string }>}
 *          rejects with ProcessTimeoutError when aborted, or the spawn error
 *          (e.g. ENOENT when the tool is not installed)
 */
function defaultRun(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) { reject(new ProcessTimeoutError(cmd)); return; }
    let child;
    try {
      child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], signal: opts.signal, killSignal: 'SIGKILL' });
    } catch (e) { reject(e); return; }
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', d => { if (stdout.length < 1_000_000) stdout += String(d); });
    child.stderr.on('data', d => { if (stderr.length < 100_000) stderr += String(d); });
    child.on('error', (e) => reject(e.name === 'AbortError' ? new ProcessTimeoutError(cmd) : e));
    child.on('close', (code) => {
      if (opts.signal?.aborted) reject(new ProcessTimeoutError(cmd));
      else resolve({ code, stdout, stderr });
    });
  });
}

/**
 * Run a command and require exit code 0.
 * @returns {Promise<string>} stdout
 * @throws {Error} with the command name and the tail of stderr
 */
async function runOk(run, cmd, args, signal) {
  const r = await run(cmd, args, { signal });
  if (r.code !== 0) {
    const detail = String(r.stderr || r.stdout || '').trim().split('\n').slice(-3).join(' ').slice(0, 300);
    throw new Error(`${cmd} failed (exit ${r.code})${detail ? `: ${detail}` : ''}`);
  }
  return r.stdout;
}

// ── Blank detection ─────────────────────────────────────────────────────────

/**
 * Parse a PGM image (binary P5 or ASCII P2, maxval ≤ 65535).
 * @param {Buffer} buf
 * @returns {{ width: number, height: number, maxval: number, pixels: number[]|Uint8Array|Uint16Array }}
 * @throws {Error} on anything that is not a well-formed PGM
 */
function parsePgm(buf) {
  const magic = buf.toString('latin1', 0, 2);
  if (magic !== 'P5' && magic !== 'P2') throw new Error('not a PGM image');
  // Header: magic, width, height, maxval — whitespace-separated, # comments.
  const fields = [];
  let i = 2;
  while (fields.length < 3 && i < buf.length) {
    const c = buf[i];
    if (c === 0x23) { while (i < buf.length && buf[i] !== 0x0a) i++; continue; }          // '#'
    if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) { i++; continue; }
    let j = i;
    while (j < buf.length && buf[j] >= 0x30 && buf[j] <= 0x39) j++;
    if (j === i) throw new Error('bad PGM header');
    fields.push(Number(buf.toString('latin1', i, j)));
    i = j;
  }
  const [width, height, maxval] = fields;
  if (!(width > 0 && height > 0 && maxval > 0 && maxval < 65536)) throw new Error('bad PGM header');
  i++; // exactly one whitespace byte after maxval
  const n = width * height;
  if (magic === 'P2') {
    const values = buf.toString('latin1', i).trim().split(/\s+/).filter(Boolean).map(Number);
    if (values.length < n) throw new Error('truncated PGM');
    return { width, height, maxval, pixels: values.slice(0, n) };
  }
  const bytesPer = maxval < 256 ? 1 : 2;
  if (buf.length - i < n * bytesPer) throw new Error('truncated PGM');
  if (bytesPer === 1) return { width, height, maxval, pixels: new Uint8Array(buf.buffer, buf.byteOffset + i, n) };
  const px = new Uint16Array(n);
  for (let k = 0; k < n; k++) px[k] = buf.readUInt16BE(i + k * 2);
  return { width, height, maxval, pixels: px };
}

/**
 * Share of "ink" pixels (darker than darkLevel) inside the page, ignoring a
 * margin at each edge.
 * @param {{ width: number, height: number, maxval: number, pixels: ArrayLike<number> }} img
 * @param {{ darkLevel?: number, margin?: number }} [opts]
 * @returns {number} percentage 0–100
 */
function inkPercent(img, opts = {}) {
  const darkLevel = opts.darkLevel ?? BLANK_DEFAULTS.darkLevel;
  const margin = Math.min(Math.max(opts.margin ?? BLANK_DEFAULTS.margin, 0), 0.4);
  const limit = (darkLevel / 255) * img.maxval;
  const x0 = Math.floor(img.width * margin), x1 = img.width - x0;
  const y0 = Math.floor(img.height * margin), y1 = img.height - y0;
  let dark = 0, total = 0;
  for (let y = y0; y < y1; y++) {
    const row = y * img.width;
    for (let x = x0; x < x1; x++) {
      total++;
      if (img.pixels[row + x] < limit) dark++;
    }
  }
  return total ? (dark / total) * 100 : 0;
}

/**
 * @param {Buffer} pgm rendered page
 * @param {{ thresholdPercent?: number, darkLevel?: number, margin?: number }} [opts]
 * @returns {{ blank: boolean, inkPercent: number }}
 */
function isBlankPage(pgm, opts = {}) {
  const ink = inkPercent(parsePgm(pgm), opts);
  return { blank: ink < (opts.thresholdPercent ?? BLANK_DEFAULTS.thresholdPercent), inkPercent: ink };
}

/**
 * Decide which pages to drop. Conservative: a single-page document is never
 * touched, and if every page looks blank nothing is removed (the scan is
 * probably very light, not empty).
 * @param {boolean[]} blankFlags one entry per page, in order
 * @returns {{ keep: number[], removed: number[], reason?: string }} 1-based page numbers
 */
function chooseBlankPages(blankFlags) {
  const all = blankFlags.map((_, i) => i + 1);
  if (blankFlags.length <= 1) return { keep: all, removed: [], reason: 'single page' };
  const removed = all.filter((_, i) => blankFlags[i]);
  if (removed.length === blankFlags.length) return { keep: all, removed: [], reason: 'every page looked blank; kept all' };
  return { keep: all.filter((_, i) => !blankFlags[i]), removed };
}

/** Compact qpdf page-range string for sorted 1-based pages: [1,2,3,5] → "1-3,5". */
function pageRanges(pages) {
  const out = [];
  for (let i = 0; i < pages.length; i++) {
    let j = i;
    while (j + 1 < pages.length && pages[j + 1] === pages[j] + 1) j++;
    out.push(i === j ? String(pages[i]) : `${pages[i]}-${pages[j]}`);
    i = j;
  }
  return out.join(',');
}

// ── Duplex ──────────────────────────────────────────────────────────────────

/** Thrown when the fronts and backs stacks don't have the same page count. */
class DuplexCountError extends Error {
  constructor(fronts, backs) {
    super(fronts === 0 || backs === 0
      ? 'Both passes need at least one page'
      : `The fronts scan has ${fronts} page${fronts === 1 ? '' : 's'} but the backs scan has ${backs}. ` +
        'Check the stack (a page may have been skipped or double-fed) and scan the backs again.');
    this.name = 'DuplexCountError';
    this.fronts = fronts;
    this.backs = backs;
  }
}

/**
 * Page order for a single-sided ADF duplex job: the backs were scanned after
 * flipping the whole stack, so they arrive in reverse (last back first).
 * Result: front 1, back 1, front 2, back 2, ... where back k is page
 * (n − k + 1) of the backs scan.
 * @param {number} fronts page count of the fronts scan
 * @param {number} backs  page count of the backs scan
 * @returns {{ src: 'front'|'back', page: number }[]}
 * @throws {DuplexCountError} when the counts differ or are zero
 */
function interleaveOrder(fronts, backs) {
  if (!Number.isInteger(fronts) || !Number.isInteger(backs) || fronts < 1 || backs < 1 || fronts !== backs) {
    throw new DuplexCountError(fronts, backs);
  }
  const order = [];
  for (let k = 1; k <= fronts; k++) {
    order.push({ src: 'front', page: k }, { src: 'back', page: backs - k + 1 });
  }
  return order;
}

/**
 * qpdf argv that writes `out` with the pages of `order`.
 * @returns {string[]}
 */
function interleaveArgs(order, frontPath, backPath, out) {
  const pages = order.flatMap(o => [o.src === 'front' ? frontPath : backPath, String(o.page)]);
  return ['--empty', '--pages', ...pages, '--', out];
}

/**
 * @param {string} file PDF path
 * @returns {Promise<number>} page count (qpdf --show-npages)
 */
async function pageCount(file, { run = defaultRun, signal } = {}) {
  const out = await runOk(run, 'qpdf', ['--show-npages', file], signal);
  const n = Number.parseInt(out.trim(), 10);
  if (!Number.isInteger(n) || n < 0) throw new Error('could not read the page count');
  return n;
}

/**
 * Interleave a fronts PDF and a backs PDF into `out`.
 * @returns {Promise<{ pages: number, order: {src:string,page:number}[] }>}
 * @throws {DuplexCountError} on unequal counts; Error when qpdf fails
 */
async function interleaveDuplex(frontPath, backPath, out, { run = defaultRun, signal } = {}) {
  const fronts = await pageCount(frontPath, { run, signal });
  const backs = await pageCount(backPath, { run, signal });
  const order = interleaveOrder(fronts, backs);
  await runOk(run, 'qpdf', interleaveArgs(order, frontPath, backPath, out), signal);
  return { pages: order.length, order };
}

// ── OCR ─────────────────────────────────────────────────────────────────────

/**
 * Validated OCR language list.
 * @param {string} [value] e.g. "eng+deu"; falls back to SCAN_OCR_LANGUAGES, then "eng"
 * @returns {string}
 */
function ocrLanguages(value) {
  for (const v of [value, process.env.SCAN_OCR_LANGUAGES, 'eng']) {
    const s = String(v ?? '').trim();
    if (s && LANG_RE.test(s)) return s.toLowerCase();
  }
  return 'eng';
}

/**
 * ocrmypdf argv. Without OCR (clean-up only) `--tesseract-timeout 0` skips
 * text recognition while still deskewing; page rotation always relies on
 * tesseract's orientation detection.
 * @param {{ ocr?: boolean, deskew?: boolean, rotate?: boolean, languages?: string }} opts
 * @returns {string[]}
 */
function ocrmypdfArgs(input, output, opts) {
  const args = ['--skip-text', '--output-type', 'pdf', '--jobs', '1', '-l', ocrLanguages(opts.languages)];
  if (opts.deskew) args.push('--deskew');
  if (opts.rotate) args.push('--rotate-pages');
  if (!opts.ocr) args.push('--tesseract-timeout', '0');
  args.push(input, output);
  return args;
}

// ── Tool detection ──────────────────────────────────────────────────────────

let toolCache = null;
const TOOL_CACHE_MS = 5 * 60_000;

/**
 * Which post-processing tools are installed (cached for 5 minutes).
 * @param {{ run?: Function, fresh?: boolean }} [opts]
 * @returns {Promise<{ qpdf: boolean, pdftoppm: boolean, ocrmypdf: boolean,
 *   languages: string[], ocr: boolean, blank: boolean, duplex: boolean }>}
 */
async function detectTools({ run = defaultRun, fresh = false } = {}) {
  if (!fresh && toolCache && Date.now() - toolCache.at < TOOL_CACHE_MS) return toolCache.value;
  const probe = async (cmd, args) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), 10_000);
    try { return await run(cmd, args, { signal: ac.signal }); } catch { return null; } finally { clearTimeout(t); }
  };
  const [qpdf, pdftoppm, ocrmypdf, langs] = await Promise.all([
    probe('qpdf', ['--version']),
    probe('pdftoppm', ['-v']),
    probe('ocrmypdf', ['--version']),
    probe('tesseract', ['--list-langs']),
  ]);
  const languages = langs && langs.code === 0
    ? String(langs.stdout).split('\n').map(s => s.trim()).filter(s => /^[a-z]{3}(?:_[a-z]+)?$/i.test(s) && s !== 'osd')
    : [];
  const value = {
    qpdf:     Boolean(qpdf && qpdf.code === 0),
    pdftoppm: Boolean(pdftoppm && pdftoppm.code === 0),   // pdftoppm -v exits 0 (99 on some old builds)
    ocrmypdf: Boolean(ocrmypdf && ocrmypdf.code === 0),
    languages,
  };
  if (pdftoppm && pdftoppm.code === 99) value.pdftoppm = true;
  value.ocr = value.ocrmypdf && languages.length > 0;
  value.blank = value.qpdf && value.pdftoppm;
  value.duplex = value.qpdf;
  toolCache = { at: Date.now(), value };
  return value;
}

/** Forget cached tool detection (tests, after installing OCR). */
function resetToolCache() { toolCache = null; }

// ── The processing pipeline ─────────────────────────────────────────────────

/**
 * Normalised processing options.
 * @param {object} [raw] client/preset input
 * @returns {{ ocr: boolean, deskew: boolean, rotate: boolean, removeBlank: boolean,
 *             blankThreshold: number, languages: string }}
 */
function normaliseOptions(raw = {}) {
  const t = Number(raw.blankThreshold);
  return {
    ocr:         raw.ocr === true,
    deskew:      raw.deskew === true,
    rotate:      raw.rotate === true,
    removeBlank: raw.removeBlank === true,
    blankThreshold: Number.isFinite(t) && t > 0 && t <= 5 ? t : BLANK_DEFAULTS.thresholdPercent,
    languages:   ocrLanguages(raw.languages),
  };
}

/** @returns {boolean} true if any processing step is requested */
function wantsProcessing(opts) {
  return Boolean(opts && (opts.ocr || opts.deskew || opts.rotate || opts.removeBlank));
}

/**
 * Run the requested steps on one scan. The original is replaced only when
 * every requested (and available) step succeeded; otherwise it is left as it
 * was and the error is reported.
 *
 * @param {string} file absolute path of the scan
 * @param {object} rawOpts processing options (see normaliseOptions)
 * @param {{ run?: Function, signal?: AbortSignal, tools?: object, log?: object }} [ctx]
 * @returns {Promise<{ status: 'done'|'skipped', steps: string[], removedPages: number[],
 *                     warnings: string[], inkPercents?: number[] }>}
 * @throws {Error} when a step fails or times out (original untouched)
 */
async function processFile(file, rawOpts, ctx = {}) {
  const run = ctx.run || defaultRun;
  const { signal } = ctx;
  const opts = normaliseOptions(rawOpts);
  const result = { status: 'skipped', steps: [], removedPages: [], warnings: [] };
  if (!wantsProcessing(opts)) { result.warnings.push('nothing to do'); return result; }
  if (path.extname(file).toLowerCase() !== '.pdf') {
    result.warnings.push('OCR, clean-up and blank-page removal apply to PDF scans only');
    return result;
  }
  const tools = ctx.tools || await detectTools({ run });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-scanproc-'));
  try {
    let current = path.join(work, 'in.pdf');
    fs.copyFileSync(file, current);

    if (opts.removeBlank) {
      if (!tools.blank) {
        result.warnings.push('blank-page removal needs qpdf and pdftoppm (poppler-utils)');
      } else {
        const n = await pageCount(current, { run, signal });
        if (n > 1) {
          await runOk(run, 'pdftoppm', ['-gray', '-r', String(BLANK_DEFAULTS.dpi), current, path.join(work, 'page')], signal);
          const pgms = fs.readdirSync(work).filter(f => /^page-\d+\.pgm$/.test(f))
            .sort((a, b) => Number(a.match(/\d+/)[0]) - Number(b.match(/\d+/)[0]));
          if (pgms.length !== n) throw new Error(`rendered ${pgms.length} of ${n} pages for the blank check`);
          const checks = pgms.map(f => isBlankPage(fs.readFileSync(path.join(work, f)), { thresholdPercent: opts.blankThreshold }));
          result.inkPercents = checks.map(c => Math.round(c.inkPercent * 1000) / 1000);
          const choice = chooseBlankPages(checks.map(c => c.blank));
          if (choice.reason && choice.reason !== 'single page') result.warnings.push(choice.reason);
          if (choice.removed.length) {
            const out = path.join(work, 'noblank.pdf');
            await runOk(run, 'qpdf', [current, '--pages', current, pageRanges(choice.keep), '--', out], signal);
            current = out;
            result.removedPages = choice.removed;
          }
        }
        result.steps.push('blank');
      }
    }

    if (opts.ocr || opts.deskew || opts.rotate) {
      if (!tools.ocrmypdf) {
        result.warnings.push('OCR and clean-up need ocrmypdf + tesseract (see docs/scanning.md)');
      } else {
        const out = path.join(work, 'ocr.pdf');
        await runOk(run, 'ocrmypdf', ocrmypdfArgs(current, out, opts), signal);
        current = out;
        if (opts.ocr) result.steps.push('ocr');
        if (opts.deskew) result.steps.push('deskew');
        if (opts.rotate) result.steps.push('rotate');
      }
    }

    if (current !== path.join(work, 'in.pdf')) {
      if (signal?.aborted) throw new ProcessTimeoutError('processing');
      // Same-directory temp name + rename: readers never see a half-written
      // file, and the dot prefix keeps it out of the scan list.
      const tmp = path.join(path.dirname(file), `.${path.basename(file)}.processing`);
      fs.copyFileSync(current, tmp);
      fs.renameSync(tmp, file);
    }
    result.status = result.steps.length ? 'done' : 'skipped';
    return result;
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = {
  BLANK_DEFAULTS,
  ProcessTimeoutError,
  DuplexCountError,
  defaultRun,
  parsePgm,
  inkPercent,
  isBlankPage,
  chooseBlankPages,
  pageRanges,
  interleaveOrder,
  interleaveArgs,
  interleaveDuplex,
  pageCount,
  ocrLanguages,
  ocrmypdfArgs,
  detectTools,
  resetToolCache,
  normaliseOptions,
  wantsProcessing,
  processFile,
};
