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
 *
 * Also: parsing `tailscale status --json` (connection state, first tailnet
 * IP, MagicDNS name) and choosing the host name remote clients should use
 * (PRINTERSHARE_TAILSCALE_HOST override, else the detected MagicDNS name).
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

/**
 * Parse `tailscale status --json` output. Never throws.
 * @param {string} stdout
 * @returns {{ connected: boolean, ip: string | null, dnsName: string | null }}
 *          dnsName is Self.DNSName without the trailing dot, validated as a
 *          DNS name (null when missing, invalid, or not connected)
 */
function parseTailscaleStatus(stdout) {
  try {
    const data = JSON.parse(String(stdout || '').trim());
    const connected = data.BackendState === 'Running';
    const ip = connected && Array.isArray(data.Self?.TailscaleIPs) && data.Self.TailscaleIPs.length
      ? String(data.Self.TailscaleIPs[0]) : null;
    const rawName = typeof data.Self?.DNSName === 'string' ? data.Self.DNSName.replace(/\.$/, '') : '';
    const dnsName = connected && DNS_NAME_RE.test(rawName) ? rawName.toLowerCase() : null;
    return { connected, ip, dnsName };
  } catch {
    return { connected: false, ip: null, dnsName: null };
  }
}

/** Fully qualified DNS name (at least two labels), no port. */
const DNS_NAME_RE = /^(?=.{3,253}$)(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

/**
 * Host name remote (tailnet) clients should use in installers and profiles:
 * PRINTERSHARE_TAILSCALE_HOST when set (host or host:port, validated by the
 * caller-supplied parser), else the detected MagicDNS name, else the
 * tailnet IP. Returns null when nothing usable is known.
 * @param {{ configured?: string, status: { connected: boolean, ip: string | null, dnsName: string | null },
 *           parseHost: (raw: string) => ({ hostname: string, port: number | null } | null) }} o
 * @returns {{ hostname: string, port: number | null, source: 'config' | 'magicdns' | 'ip' } | null}
 */
function tailscaleClientHost({ configured, status, parseHost }) {
  if (configured) {
    const h = parseHost(configured);
    return h ? { ...h, source: 'config' } : null;
  }
  if (status.dnsName) {
    const h = parseHost(status.dnsName);
    if (h) return { ...h, source: 'magicdns' };
  }
  if (status.ip) {
    const h = parseHost(status.ip.includes(':') ? `[${status.ip}]` : status.ip);
    if (h) return { ...h, source: 'ip' };
  }
  return null;
}

module.exports = { isValidAuthKey, buildUpArgs, writeKeyFile, tailscaleUpWithKey, parseTailscaleStatus, tailscaleClientHost };
