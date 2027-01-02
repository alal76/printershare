'use strict';

/**
 * @module lib/scanner-buttons
 * @description Physical scanner buttons via scanbd.
 *
 * scanbd polls the scanner's SANE "sensor" options and runs a script when a
 * button is pressed. PrinterShare generates the scanbd device section
 * (renderScanbdConfig) and ships the script (scripts/scanbd/
 * printershare-button.sh), which calls POST /api/v1/scanner-button with a
 * per-install token. The portal then runs the mapped preset and delivers
 * the result to the chosen destination.
 *
 *   detectButtons()      which buttons the device reports (`scanimage -A`)
 *   read/write config    `$PORTAL_DATA_DIR/scanner-buttons.json`
 *   button token         `$PORTAL_DATA_DIR/scanner-button.token` (0600,
 *                        generated on first use; scanbd's script reads it)
 *
 * Destinations:
 *   scans      the Scans folder (the Samba/NFS share; Paperless consumes it
 *              too in the default Docker setup)
 *   folder     a sub-folder of the Scans folder
 *   paperless  PAPERLESS_CONSUME_DIR, when set (a separate consume folder)
 */

const fs     = require('node:fs');
const path   = require('node:path');
const crypto = require('node:crypto');

const BUTTON_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const FOLDER_RE = /^[A-Za-z0-9][A-Za-z0-9 _.-]{0,39}$/;
const DESTINATIONS = ['scans', 'folder', 'paperless'];
const MAX_ACTIONS = 8;
/** Where the installers put the trigger script. */
const DEFAULT_SCRIPT = '/usr/local/bin/printershare-button.sh';

function dataDir() { return process.env.PORTAL_DATA_DIR || '/app/data'; }
function configPath() { return path.join(dataDir(), 'scanner-buttons.json'); }
function tokenPath() { return path.join(dataDir(), 'scanner-button.token'); }

/** @returns {{ enabled: boolean, device: string, actions: object[] }} defaults */
function defaultConfig() {
  return { enabled: false, device: '', actions: [{ button: 'scan', presetId: 'document', destination: 'scans', folder: '' }] };
}

/**
 * Parse `scanimage -A` output and return the hardware button / sensor options.
 * Backends expose buttons as read-only boolean options, usually in a
 * "Sensors" (or "Buttons") group and/or flagged `[hardware]`, e.g.
 *
 *     Sensors:
 *       --scan[=(yes|no)] [no] [hardware]
 *           Scan button
 *
 * Settings such as pixma's `--button-controlled` are not buttons and are skipped.
 * @param {string} text
 * @returns {{ name: string, description: string }[]}
 */
function parseSaneButtons(text) {
  const out = [];
  let group = '';
  let last = null;
  for (const line of String(text || '').split('\n')) {
    const g = line.match(/^ {2}(\S[^:]*):\s*$/);
    if (g) { group = g[1]; last = null; continue; }
    const o = line.match(/^\s{4,}--?([A-Za-z0-9][\w-]*)(\[?=?\(?yes\|no\)?\]?)?(.*)$/);
    if (o) {
      last = null;
      const name = o[1].toLowerCase();
      const isBool = Boolean(o[2]);
      const flags = o[3] || '';
      const inSensorGroup = /sensor|button/i.test(group);
      const hardware = /\[hardware\]/.test(flags) || /\[read-only\]/.test(flags);
      if (isBool && (inSensorGroup || hardware) && !/controlled|wait/.test(name) && BUTTON_RE.test(name)) {
        last = { name, description: '' };
        if (!out.some(b => b.name === name)) out.push(last);
      }
      continue;
    }
    if (last && !last.description && /^\s{8,}\S/.test(line)) last.description = line.trim().slice(0, 80);
  }
  return out;
}

/**
 * Validate and normalise a button config.
 * @param {object} input
 * @param {{ presetIds: string[], paperlessAvailable: boolean }} ctx
 * @returns {{ ok: true, config: object } | { ok: false, errors: string[] }}
 */
function validateConfig(input, ctx) {
  const errors = [];
  const src = input && typeof input === 'object' ? input : {};
  const device = String(src.device ?? '').trim();
  // eslint-disable-next-line no-control-regex -- reject control characters in the device id
  if (device.length > 200 || /[\u0000-\u001f"\\]/.test(device)) errors.push('device id contains invalid characters');
  const actions = Array.isArray(src.actions) ? src.actions : [];
  if (actions.length > MAX_ACTIONS) errors.push(`at most ${MAX_ACTIONS} buttons`);
  const seen = new Set();
  const clean = actions.slice(0, MAX_ACTIONS).map((a, i) => {
    const n = `button ${i + 1}`;
    const button = String(a?.button ?? '').toLowerCase();
    if (!BUTTON_RE.test(button)) errors.push(`${n}: name must be lowercase letters, digits, - or _`);
    else if (seen.has(button)) errors.push(`${n}: "${button}" is mapped twice`);
    seen.add(button);
    const presetId = String(a?.presetId ?? '');
    if (!ctx.presetIds.includes(presetId)) errors.push(`${n}: unknown preset "${presetId}"`);
    const destination = String(a?.destination ?? 'scans');
    if (!DESTINATIONS.includes(destination)) errors.push(`${n}: destination must be ${DESTINATIONS.join(', ')}`);
    if (destination === 'paperless' && !ctx.paperlessAvailable) {
      errors.push(`${n}: PAPERLESS_CONSUME_DIR is not set (in the default Docker setup Paperless already consumes the Scans folder)`);
    }
    const folder = destination === 'folder' ? String(a?.folder ?? '').trim() : '';
    if (destination === 'folder' && (!FOLDER_RE.test(folder) || folder.includes('..'))) {
      errors.push(`${n}: folder must be a simple name (letters, digits, space, . _ -)`);
    }
    return { button, presetId, destination, folder };
  });
  if (src.enabled === true && clean.length === 0) errors.push('map at least one button before enabling');
  if (errors.length) return { ok: false, errors };
  return { ok: true, config: { enabled: src.enabled === true, device, actions: clean } };
}

/** @returns {object} the stored config (defaults when missing/corrupt) */
function readConfig() {
  try {
    const c = JSON.parse(fs.readFileSync(configPath(), 'utf8'));
    return { ...defaultConfig(), ...c, actions: Array.isArray(c.actions) ? c.actions : [] };
  } catch {
    return defaultConfig();
  }
}

/** Persist a validated config (0600, atomic). */
function writeConfig(config) {
  fs.mkdirSync(dataDir(), { recursive: true });
  const tmp = `${configPath()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(config, null, 2), { mode: 0o600 });
  fs.renameSync(tmp, configPath());
}

/**
 * The token scanbd's script presents; created (0600) on first call.
 * @returns {string} 64 hex characters
 */
function ensureToken() {
  try {
    const t = fs.readFileSync(tokenPath(), 'utf8').trim();
    if (/^[0-9a-f]{64}$/.test(t)) return t;
  } catch { /* create below */ }
  fs.mkdirSync(dataDir(), { recursive: true });
  const t = crypto.randomBytes(32).toString('hex');
  fs.writeFileSync(tokenPath(), `${t}\n`, { mode: 0o600 });
  return t;
}

/**
 * Constant-time token check.
 * @param {unknown} presented header value
 * @returns {boolean}
 */
function checkToken(presented) {
  let expected;
  try { expected = fs.readFileSync(tokenPath(), 'utf8').trim(); } catch { return false; }
  if (!/^[0-9a-f]{64}$/.test(expected) || typeof presented !== 'string') return false;
  const a = Buffer.from(presented.trim());
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Escape a string for a POSIX extended regular expression. */
function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * scanbd device section for /etc/scanbd/scanner.d/printershare.conf
 * (included from scanbd.conf). One action per mapped button; every action
 * runs the same script, which reads the button from SCANBD_ACTION.
 * @param {object} config validated config
 * @param {{ script?: string, presets?: object[] }} [opts]
 * @returns {string}
 */
function renderScanbdConfig(config, opts = {}) {
  const script = opts.script || DEFAULT_SCRIPT;
  const presetName = id => opts.presets?.find(p => p.id === id)?.name || id;
  const filter = config.device ? `^${escapeRegex(config.device)}$` : '^.*';
  const lines = [
    '# Generated by PrinterShare (Scan → Scanner button). Regenerate after',
    '# changing the mapping; include it from /etc/scanbd/scanbd.conf with',
    '#   include(scanner.d/printershare.conf)',
    'device printershare {',
    `    filter = "${filter}"`,
    '    desc   = "PrinterShare scanner buttons"',
  ];
  for (const a of config.actions || []) {
    const dest = a.destination === 'folder' ? `Scans/${a.folder}` : a.destination === 'paperless' ? 'Paperless' : 'Scans folder';
    lines.push(
      `    action printershare_${a.button.replaceAll('-', '_')} {`,
      `        filter = "^${escapeRegex(a.button)}$"`,
      '        numerical-trigger {',
      '            from-value = 0',
      '            to-value   = 1',
      '        }',
      `        desc   = "${presetName(a.presetId).replaceAll('"', '')} to ${dest}"`,
      `        script = "${script}"`,
      '    }',
    );
  }
  lines.push('}', '');
  return lines.join('\n');
}

/**
 * Button name from scanbd's action name (`printershare_<button>`).
 * Dashes in button names are written as `_` in action names, so both forms
 * are matched against the config.
 * @returns {object|null} the matching action
 */
function findAction(config, name) {
  const n = String(name || '').toLowerCase().replace(/^printershare_/, '');
  return (config.actions || []).find(a => a.button === n || a.button.replaceAll('-', '_') === n) || null;
}

/**
 * Absolute directory for a destination.
 * @param {object} action validated action
 * @param {string} scansPath SCANS_PATH
 * @returns {string|null} null when the destination is the Scans folder itself
 */
function destinationDir(action, scansPath) {
  if (action.destination === 'folder') return path.join(scansPath, path.basename(action.folder));
  if (action.destination === 'paperless') return process.env.PAPERLESS_CONSUME_DIR || null;
  return null;
}

module.exports = {
  DESTINATIONS, DEFAULT_SCRIPT, MAX_ACTIONS,
  parseSaneButtons, validateConfig, readConfig, writeConfig, defaultConfig,
  ensureToken, checkToken, renderScanbdConfig, findAction, destinationDir, escapeRegex,
};
