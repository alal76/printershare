'use strict';

/**
 * @module lib/scan-presets
 * @description Scan presets: named bundles of scan settings (resolution,
 * colour mode, format, source) plus post-processing defaults (OCR,
 * deskew/rotate, blank-page removal). Used for one-tap scans in the UI and
 * by the physical scanner button (lib/scanner-buttons).
 *
 * Four built-ins (Receipt, Document, Photo, Custom) are always present; the
 * user may edit them (stored as overrides, "reset" deletes the override) and
 * add up to MAX_CUSTOM own presets.
 *
 * Storage: `$PORTAL_DATA_DIR/scan-presets.json`
 *   { "overrides": { "<builtin id>": Preset }, "custom": Preset[] }
 * A missing or corrupt file means "built-ins only".
 */

const fs   = require('node:fs');
const path = require('node:path');

const RESOLUTIONS = [75, 100, 150, 200, 300, 600, 1200];
const MODES   = ['Color', 'Grayscale', 'Line Art'];
const FORMATS = ['pdf', 'jpg', 'png', 'tiff'];
const QUALITIES = ['high', 'medium', 'low'];
const SOURCES = ['Flatbed', 'ADF'];
const MAX_CUSTOM = 20;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** @type {ReadonlyArray<object>} */
const BUILTINS = Object.freeze([
  { id: 'receipt',  name: 'Receipt',  resolution: 300, mode: 'Grayscale', format: 'pdf', quality: 'medium', source: 'Flatbed',
    ocr: true,  deskew: true,  rotate: false, removeBlank: false, blankThreshold: 0.05 },
  { id: 'document', name: 'Document', resolution: 300, mode: 'Color',     format: 'pdf', quality: 'medium', source: 'Flatbed',
    ocr: true,  deskew: true,  rotate: true,  removeBlank: true,  blankThreshold: 0.05 },
  { id: 'photo',    name: 'Photo',    resolution: 600, mode: 'Color',     format: 'jpg', quality: 'high',   source: 'Flatbed',
    ocr: false, deskew: false, rotate: false, removeBlank: false, blankThreshold: 0.05 },
  { id: 'custom',   name: 'Custom',   resolution: 300, mode: 'Color',     format: 'pdf', quality: 'high',   source: 'Flatbed',
    ocr: false, deskew: false, rotate: false, removeBlank: false, blankThreshold: 0.05 },
].map(p => Object.freeze(p)));

/** @returns {string} absolute path of the presets file (env read per call for tests). */
function storePath() {
  return path.join(process.env.PORTAL_DATA_DIR || '/app/data', 'scan-presets.json');
}

/** @returns {{ overrides: Record<string, object>, custom: object[] }} */
function readStore() {
  try {
    const s = JSON.parse(fs.readFileSync(storePath(), 'utf8'));
    return {
      overrides: s && typeof s.overrides === 'object' && s.overrides ? s.overrides : {},
      custom: Array.isArray(s?.custom) ? s.custom : [],
    };
  } catch {
    return { overrides: {}, custom: [] };
  }
}

/** Persist atomically (temp file + rename, mode 0600). */
function writeStore(store) {
  const file = storePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(store, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, file);
}

/** Printable single-line text, trimmed to `max` characters. */
function cleanName(v, max = 40) {
  // eslint-disable-next-line no-control-regex -- stripping control characters is the point
  return String(v ?? '').replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

/**
 * Validate and normalise a preset. Unknown keys are dropped.
 * @param {object} input
 * @param {object} [base] values used for missing fields (edits are partial)
 * @returns {{ ok: true, preset: object } | { ok: false, errors: string[] }}
 */
function validatePreset(input, base = BUILTINS[3]) {
  const src = { ...base, ...(input && typeof input === 'object' ? input : {}) };
  const errors = [];
  const name = cleanName(src.name);
  if (!name) errors.push('name is required');
  const resolution = Number(src.resolution);
  if (!RESOLUTIONS.includes(resolution)) errors.push(`resolution must be one of ${RESOLUTIONS.join(', ')}`);
  if (!MODES.includes(src.mode)) errors.push(`mode must be one of ${MODES.join(', ')}`);
  if (!FORMATS.includes(src.format)) errors.push(`format must be one of ${FORMATS.join(', ')}`);
  if (!QUALITIES.includes(src.quality)) errors.push(`quality must be one of ${QUALITIES.join(', ')}`);
  if (!SOURCES.includes(src.source)) errors.push(`source must be one of ${SOURCES.join(', ')}`);
  for (const k of ['ocr', 'deskew', 'rotate', 'removeBlank']) {
    if (typeof src[k] !== 'boolean') errors.push(`${k} must be true or false`);
  }
  const blankThreshold = Number(src.blankThreshold);
  if (!(Number.isFinite(blankThreshold) && blankThreshold > 0 && blankThreshold <= 5)) {
    errors.push('blankThreshold must be a percentage between 0 and 5');
  }
  if (src.format !== 'pdf' && (src.ocr || src.deskew || src.rotate || src.removeBlank)) {
    errors.push('OCR, clean-up and blank-page removal need PDF output');
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    preset: {
      name, resolution, mode: src.mode, format: src.format, quality: src.quality, source: src.source,
      ocr: src.ocr, deskew: src.deskew, rotate: src.rotate, removeBlank: src.removeBlank, blankThreshold,
    },
  };
}

/**
 * All presets: built-ins (with user overrides applied) then custom ones.
 * @returns {object[]} each with `id`, `builtin` and `modified` flags
 */
function listPresets() {
  const store = readStore();
  const out = BUILTINS.map(b => {
    const o = store.overrides[b.id];
    const v = o ? validatePreset(o, b) : null;
    return { ...(v?.ok ? { ...b, ...v.preset } : b), id: b.id, builtin: true, modified: Boolean(v?.ok) };
  });
  for (const c of store.custom) {
    if (!c || !ID_RE.test(String(c.id))) continue;
    const v = validatePreset(c);
    if (v.ok) out.push({ ...v.preset, id: c.id, builtin: false, modified: false });
  }
  return out;
}

/** @returns {object|null} one preset by id */
function getPreset(id) {
  return listPresets().find(p => p.id === id) ?? null;
}

/** URL-safe id from a name, unique among existing presets. */
function makeId(name, taken) {
  const base = cleanName(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'preset';
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

/**
 * Create a custom preset.
 * @returns {{ ok: true, preset: object } | { ok: false, errors: string[] }}
 */
function createPreset(input) {
  const v = validatePreset(input);
  if (!v.ok) return v;
  const store = readStore();
  if (store.custom.length >= MAX_CUSTOM) return { ok: false, errors: [`at most ${MAX_CUSTOM} custom presets`] };
  const id = makeId(v.preset.name, new Set(listPresets().map(p => p.id)));
  store.custom.push({ ...v.preset, id });
  writeStore(store);
  return { ok: true, preset: getPreset(id) };
}

/**
 * Edit a preset (partial update). Built-ins are stored as overrides.
 * @returns {{ ok: true, preset: object } | { ok: false, errors: string[], notFound?: boolean }}
 */
function updatePreset(id, patch) {
  const current = getPreset(id);
  if (!current) return { ok: false, errors: ['preset not found'], notFound: true };
  const v = validatePreset(patch, current);
  if (!v.ok) return v;
  const store = readStore();
  if (current.builtin) store.overrides[id] = v.preset;
  else store.custom = store.custom.map(c => (c.id === id ? { ...v.preset, id } : c));
  writeStore(store);
  return { ok: true, preset: getPreset(id) };
}

/**
 * Delete a custom preset, or reset a built-in to its defaults.
 * @returns {{ ok: boolean, reset?: boolean, notFound?: boolean }}
 */
function deletePreset(id) {
  const current = getPreset(id);
  if (!current) return { ok: false, notFound: true };
  const store = readStore();
  if (current.builtin) delete store.overrides[id];
  else store.custom = store.custom.filter(c => c.id !== id);
  writeStore(store);
  return { ok: true, reset: current.builtin };
}

/** scanservjs pipeline names (must match its built-in pipeline list). */
const QUALITY_PIPE = { high: '@:pipeline.high-quality', medium: '@:pipeline.medium-quality', low: '@:pipeline.low-quality' };

/**
 * scanservjs pipeline for a preset.
 * @returns {string}
 */
function pipelineFor(preset) {
  switch (preset.format) {
    case 'pdf':  return `PDF (JPG | ${QUALITY_PIPE[preset.quality] || QUALITY_PIPE.high})`;
    case 'jpg':  return `JPG | ${QUALITY_PIPE[preset.quality] || QUALITY_PIPE.high}`;
    case 'png':  return 'PNG';
    default:     return 'TIF | @:pipeline.lzw-compressed';
  }
}

/**
 * Turn a preset into the scan request (POST /api/v1/scans/run body) and the
 * post-processing options for the job queue.
 * @returns {{ request: object, processing: object }}
 */
function scanRequestFromPreset(preset) {
  return {
    request: {
      params: { resolution: preset.resolution, mode: preset.mode, source: preset.source },
      pipeline: pipelineFor(preset),
      filters: [],
      // ADF + PDF: scanservjs feeds the whole stack into one document.
      batch: preset.source === 'ADF' && preset.format === 'pdf' ? 'auto' : 'none',
      index: 1,
    },
    processing: {
      ocr: preset.ocr, deskew: preset.deskew, rotate: preset.rotate,
      removeBlank: preset.removeBlank, blankThreshold: preset.blankThreshold,
    },
  };
}

module.exports = {
  BUILTINS, RESOLUTIONS, MODES, FORMATS, QUALITIES, SOURCES, MAX_CUSTOM,
  validatePreset, listPresets, getPreset, createPreset, updatePreset, deletePreset,
  pipelineFor, scanRequestFromPreset,
};
