// Beta test version v1.3.0
'use strict';

/**
 * @module lib/device-lock
 * @description Single-process mutex that mediates ownership of the USB
 * printer/scanner between CUPS and SANE for legacy (non-IPP-over-USB)
 * multi-function devices.
 *
 * The Linux kernel only allows one userspace process to hold a USB
 * interface at a time.  CUPS keeps the interface open while a print
 * queue is enabled, which blocks the SANE backend with "Error during
 * device I/O".  This module:
 *
 *   - Serializes overlapping scan requests behind a Promise chain.
 *   - Calls `cupsdisable -h <queue>` before a scan so CUPS releases
 *     the kernel handle (the `-h` flag waits for any in-flight print
 *     job to finish first, so prints aren't truncated).
 *   - Calls `cupsenable <queue>` after the scan so CUPS reclaims the
 *     device and any spooled jobs resume.
 *
 * For modern IPP-over-USB devices this lock is a no-op: ipp-usb already
 * mediates the kernel handle, so neither cupsd nor SANE touch USB.
 */

const { spawnSync } = require('node:child_process');
const { cupsCmd } = require('./deployment');
const { makeLogger } = require('./logger');

const log = makeLogger('device-lock');

/** Sequential lock chain — every withScanLock() awaits the previous one. */
let chain = Promise.resolve();

/** Telemetry counters surfaced via getJobStatus() for the dashboard. */
let activeCount = 0;
let queuedCount = 0;
let totalCompleted = 0;
let lastDurationMs = 0;
let lastStartedAt = null;
let lastFinishedAt = null;

/**
 * Run a CUPS CLI command (locally or inside the cups container).
 * `args` is the full argv as the user would type it: `['cupsdisable', '-h', q]`.
 * Returns stdout (trimmed) or throws.
 * @param {string[]} args argv (no shell; queue names come from lpstat)
 * @param {number} [timeout] ms
 * @returns {string}
 * @throws {Error} spawn failure or non-zero exit (stderr, ≤300 chars)
 */
function runCups(args, timeout = 10_000) {
  const { cmd, args: cmdArgs } = cupsCmd(args);
  const r = spawnSync(cmd, cmdArgs, {
    encoding: 'utf8',
    timeout,
  });
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error((r.stderr || `exit ${r.status}`).slice(0, 300));
  }
  return (r.stdout || '').trim();
}

/**
 * Best-effort variant of runCups: never throws.
 * @param {string[]} args @param {number} [timeout]
 * @returns {string} stdout, or '' on any failure
 */
function tryRunCups(args, timeout) {
  try { return runCups(args, timeout); } catch { return ''; }
}

/**
 * List every CUPS print queue name.
 * @returns {string[]} queue names; [] if CUPS is unreachable
 */
function listQueues() {
  try {
    const out = runCups(['lpstat', '-p'], 5_000);
    const names = [];
    const re = /^printer (\S+)\s/gm;
    let m;
    while ((m = re.exec(out)) !== null) names.push(m[1]);
    return names;
  } catch { return []; }
}

/** Sleep helper — Promise-based, no busy-wait. */
function sleep(ms) {
  return new Promise(resolve => { setTimeout(resolve, ms); });
}

/**
 * Acquire the device lock, hand the USB device from CUPS to SANE, run `fn`,
 * then hand the device back to CUPS.
 *
 * Note: *every* CUPS queue is held for the duration (not just the one on the
 * same device) — CUPS can't tell us which queue owns which USB interface
 * reliably, and holding an unrelated queue for a few seconds is harmless
 * (jobs just wait in the spool). Only queues we successfully disabled are
 * re-enabled, so a queue an admin had disabled on purpose stays disabled
 * unless its cupsdisable call also succeeded.
 *
 * @template T
 * @param {() => Promise<T>} fn  Async work that needs exclusive USB access.
 * @returns {Promise<T>} resolves/rejects with fn's result; later callers
 *          still run even if this one rejects
 */
function withScanLock(fn) {
  queuedCount += 1;
  const next = chain.then(async () => {
    queuedCount = Math.max(0, queuedCount - 1);
    activeCount += 1;
    const startedAt = Date.now();
    lastStartedAt = new Date(startedAt).toISOString();
    const queues = listQueues();
    const disabled = [];
    try {
      // 1) Tell CUPS to release the device.  -h = "hold queue, wait for any
      //    active job to finish".  Most legacy queues will release within ~1 s.
      for (const q of queues) {
        try {
          runCups(['cupsdisable', '-h', q], 30_000);
          disabled.push(q);
        } catch (e) {
          // Disable failed — note and continue; we still try to scan.
          log.warn(`cupsdisable ${q} failed`, { error: e.message });
        }
      }

      // 2) Brief pause so the kernel actually releases the handle.
      await sleep(1500);

      // 3) Run the scan (or other USB-claiming work).
      return await fn();
    } finally {
      // 4) Always re-enable queues so the printer remains usable.
      for (const q of disabled) {
        tryRunCups(['cupsenable', q], 5_000);
      }
      activeCount = Math.max(0, activeCount - 1);
      totalCompleted += 1;
      lastDurationMs = Date.now() - startedAt;
      lastFinishedAt = new Date().toISOString();
    }
  });

  // Keep the chain alive even if this job errored.
  chain = next.catch(() => undefined);
  return next;
}

/**
 * Snapshot of the scan-lock state for dashboards / health endpoints.
 * @returns {{active:number, queued:number, completed:number, lastDurationMs:number, lastStartedAt:string|null, lastFinishedAt:string|null}}
 */
function getJobStatus() {
  return {
    active:         activeCount,
    queued:         queuedCount,
    completed:      totalCompleted,
    lastDurationMs,
    lastStartedAt,
    lastFinishedAt,
  };
}

module.exports = { withScanLock, listQueues, getJobStatus };
