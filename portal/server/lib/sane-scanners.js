// Beta test version v1.3.0
'use strict';

/**
 * @module lib/sane-scanners
 * @description Cached SANE scanner discovery (`scanimage -L`), shared by the
 * devices route and the drivers & setup route. Moved out of routes/devices.js
 * unchanged so both callers share one cache.
 */

const { spawn } = require('node:child_process');
const { scanCmd } = require('./deployment');

/**
 * Run a command asynchronously and resolve with its combined stdout+stderr
 * regardless of exit code — mirrors the tolerant "just give me whatever
 * came back" semantics `collectSaneRaw` already relied on with
 * `spawnSync` (scanimage routinely exits non-zero while still printing a
 * useful device list). Only a hard spawn failure (e.g. ENOENT) resolves
 * to an empty string, matching the try/catch → '' fallback it replaces.
 * @param {string} cmd
 * @param {string[]} args
 * @param {number} timeout
 * @returns {Promise<string>}
 */
function spawnRawAsync(cmd, args, timeout) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(cmd, args, { timeout });
    } catch {
      resolve('');
      return;
    }
    let out = '';
    child.stdout.on('data', d => { out += d.toString('utf8'); });
    child.stderr.on('data', d => { out += d.toString('utf8'); });
    child.on('error', () => resolve(out));
    child.on('close', () => resolve(out));
  });
}

/**
 * Parse `scanimage -L` output into a list of scanner descriptors.
 * Output format:
 *   device `xerox_mfp:libusb:001:002' is a Samsung SCX-3400 Series ...
 * @returns {Array<{device:string, vendor:string, model:string, type:string}>}
 */
// `scanimage -L` is expensive — sane-airscan's eSCL/WS-Discovery probing
// alone routinely takes 8-11s, measured live (a device with both a USB
// and a network/airscan entry is worst-case, since both backends get
// probed). Under Node's single-threaded event loop, every spawnSync call
// this slow blocks *all* other requests for its full duration, not just
// the caller's — confirmed live: a /health request fired 0.5s after a
// /devices request wasn't served until the /devices request's own
// spawnSync finished, ~8s later. With GET /devices polled every 30s from
// the Dashboard, that's a large fraction of the portal's time spent
// completely unresponsive. Caching the raw probe result is the direct
// fix: polling this often doesn't need genuinely fresh data every time.
const SANE_RAW_CACHE_TTL_MS = 15_000;
let _saneRawCache = null; // { ts: number, raw: string }

/**
 * Run `scanimage -L` (cached — see above) and return its combined
 * stdout+stderr. Helpers that need different views of the data (scanner
 * descriptors / USB bus:device pairs) parse this raw output instead of
 * re-invoking the CLI.
 *
 * Async via `spawn`, not `spawnSync`: this command was measured taking
 * 8-11s, and under spawnSync that blocks the *entire* Node process for
 * that whole duration — every other in-flight request too, not just this
 * one (confirmed live: a concurrent /health request stalled for the same
 * ~8s). The cache above already keeps this off the hot path for most
 * calls; this is what fixes the remaining cache-miss case.
 * @returns {Promise<string>}
 */
async function collectSaneRaw() {
  const now = Date.now();
  if (_saneRawCache && (now - _saneRawCache.ts) < SANE_RAW_CACHE_TTL_MS) {
    return _saneRawCache.raw;
  }
  const { cmd, args } = scanCmd(['scanimage', '-L']);
  // Generous timeout — the command itself has been observed taking
  // ~10.7s; a shorter bound risks the kill signal truncating mid-flush
  // rather than the command ever completing cleanly.
  const raw = await spawnRawAsync(cmd, args, 20_000);
  _saneRawCache = { ts: now, raw };
  return raw;
}

/**
 * Parse raw `scanimage -L` output (from collectSaneRaw) into scanner
 * descriptors. Lines that don't match the "device `id' is a VENDOR MODEL
 * TYPE" shape (warnings, "No scanners were identified") are ignored.
 * @param {string} raw
 * @returns {Array<{device:string, vendor:string, model:string, type:string}>}
 */
function parseSaneScanners(raw) {
  const out = [];
  const re = /^device `([^']+)'\s+is\s+a\s+(\S+)\s+(.+?)\s+(\S+)\s*$/gm;
  let m;
  while ((m = re.exec(raw)) !== null) {
    out.push({ device: m[1], vendor: m[2], model: m[3], type: m[4] });
  }
  return out;
}

module.exports = { spawnRawAsync, collectSaneRaw, parseSaneScanners };
