// Beta test version v1.3.0
/**
 * tailscale — run `tailscale up` with an auth key without putting the key on
 * the command line (argv is readable by every local user via `ps` and
 * /proc/<pid>/cmdline).
 *
 * The key is written to a private temporary file (directory 0700, file 0600)
 * and passed as `--auth-key=file:<path>`, which the tailscale CLI reads
 * itself. The file is removed as soon as the command exits (or fails to
 * start).
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');

/** Tailscale auth keys look like `tskey-auth-<id>-<secret>`. */
const AUTH_KEY_RE = /^tskey-[A-Za-z0-9-]{8,200}$/;

/** @param {unknown} key @returns {boolean} */
function isValidAuthKey(key) {
  return typeof key === 'string' && AUTH_KEY_RE.test(key.trim());
}

/**
 * argv for `tailscale up` reading the key from `keyFile`. Never contains the key.
 * @param {string} keyFile
 * @returns {string[]}
 */
function buildUpArgs(keyFile) {
  return ['up', `--auth-key=file:${keyFile}`, '--accept-routes'];
}

/**
 * Write `key` to a fresh private temp file.
 * @param {string} key
 * @param {string} [baseDir] defaults to os.tmpdir()
 * @returns {{ file: string, cleanup: () => void }}
 */
function writeKeyFile(key, baseDir = os.tmpdir()) {
  const dir = fs.mkdtempSync(path.join(baseDir, 'ps-ts-'));
  fs.chmodSync(dir, 0o700);
  const file = path.join(dir, 'authkey');
  fs.writeFileSync(file, `${key.trim()}\n`, { mode: 0o600, flag: 'wx' });
  const cleanup = () => { fs.rmSync(dir, { recursive: true, force: true }); };
  return { file, cleanup };
}

/**
 * Run `tailscale up` with `key`. Resolves with the exit code; the key file is
 * always removed afterwards.
 * @param {string} key
 * @param {{ spawnFn?: typeof spawn, timeout?: number, baseDir?: string }} [opts]
 * @returns {Promise<number>}
 * @throws {Error} invalid key format (nothing is run)
 */
function tailscaleUpWithKey(key, opts = {}) {
  if (!isValidAuthKey(key)) return Promise.reject(new Error('Invalid Tailscale auth key format'));
  const spawnFn = opts.spawnFn || spawn;
  const { file, cleanup } = writeKeyFile(key, opts.baseDir);
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawnFn('tailscale', buildUpArgs(file), { stdio: 'ignore', timeout: opts.timeout ?? 60_000 });
    } catch (err) {
      cleanup();
      reject(err);
      return;
    }
    child.on('error', (err) => { cleanup(); reject(err); });
    child.on('close', (code) => { cleanup(); resolve(code ?? 1); });
  });
}

module.exports = { isValidAuthKey, buildUpArgs, writeKeyFile, tailscaleUpWithKey };
