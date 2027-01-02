// Beta test version v1.3.0
'use strict';

/**
 * @module lib/rclone-config
 * @description Create/replace an rclone remote by editing rclone's config
 * file directly, so OAuth tokens and S3 keys are never passed on a command
 * line (`rclone config create … token=…` exposes them to every local user
 * via `ps` / /proc/<pid>/cmdline).
 *
 * The file is rewritten atomically (temp file + rename) with mode 0600 in a
 * 0700 directory. The config path is RCLONE_CONFIG if set, else what
 * `rclone config file` reports, else ~/.config/rclone/rclone.conf.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const REMOTE_NAME_RE = /^[A-Za-z0-9_-]{1,64}$/;
const KEY_RE = /^[a-z0-9_]{1,64}$/;

/**
 * @param {Record<string, string>} fields
 * @throws {Error} on bad keys or values with control characters
 */
function validateFields(fields) {
  for (const [k, v] of Object.entries(fields)) {
    if (!KEY_RE.test(k)) throw new Error(`invalid rclone option name: ${k}`);
    // eslint-disable-next-line no-control-regex
    if (typeof v !== 'string' || /[\u0000-\u001f\u007f]/.test(v)) throw new Error(`invalid value for ${k}`);
  }
}

/**
 * Replace (or append) the `[name]` section of an rclone config file.
 * Other sections and comments are preserved. Pure.
 * @param {string} text   current config file contents ('' if none)
 * @param {string} name   remote name
 * @param {Record<string, string>} fields e.g. `{ type: 'drive', token: '{…}' }`
 * @returns {string}
 * @throws {Error} invalid name/fields
 */
function upsertRemote(text, name, fields) {
  if (!REMOTE_NAME_RE.test(name)) throw new Error('invalid remote name');
  validateFields(fields);
  const lines = String(text || '').split('\n');
  const out = [];
  let skipping = false;
  for (const line of lines) {
    const m = /^\s*\[([^\]]*)\]\s*$/.exec(line);
    if (m) skipping = m[1] === name;
    if (!skipping) out.push(line);
  }
  while (out.length && out[out.length - 1].trim() === '') out.pop();
  if (out.length) out.push('');
  out.push(`[${name}]`, ...Object.entries(fields).map(([k, v]) => `${k} = ${v}`), '');
  return out.join('\n');
}

/**
 * Normalise a pasted OAuth token: must be a JSON object (what `rclone
 * authorize` prints); returned as single-line JSON.
 * @param {unknown} token
 * @returns {string}
 * @throws {Error} if not a JSON object
 */
function normaliseToken(token) {
  let parsed;
  try { parsed = JSON.parse(String(token)); } catch { throw new Error('token must be the JSON printed by `rclone authorize`'); }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('token must be a JSON object');
  return JSON.stringify(parsed);
}

/**
 * Where rclone keeps its config.
 * @param {{ env?: NodeJS.ProcessEnv, exec?: typeof execFileSync }} [o]
 * @returns {string}
 */
function configPath({ env = process.env, exec = execFileSync } = {}) {
  if (env.RCLONE_CONFIG) return env.RCLONE_CONFIG;
  try {
    const out = String(exec('rclone', ['config', 'file'], { encoding: 'utf8', timeout: 5_000 }));
    const p = out.trim().split('\n').pop()?.trim();
    if (p && path.isAbsolute(p)) return p;
  } catch { /* rclone missing or old: fall through */ }
  return path.join(os.homedir(), '.config', 'rclone', 'rclone.conf');
}

/**
 * Create or replace remote `name` in the rclone config file (0600, atomic).
 * @param {string} name
 * @param {Record<string, string>} fields
 * @param {{ file?: string }} [o] config path override (tests)
 * @returns {string} the config file path written
 */
function writeRemote(name, fields, o = {}) {
  const file = o.file || configPath();
  const dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let current = '';
  try { current = fs.readFileSync(file, 'utf8'); } catch { /* new file */ }
  const next = upsertRemote(current, name, fields);
  const tmp = path.join(dir, `.rclone.conf.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, next, { mode: 0o600, flag: 'wx' });
  fs.renameSync(tmp, file);
  fs.chmodSync(file, 0o600);
  return file;
}

module.exports = { upsertRemote, normaliseToken, configPath, writeRemote };
