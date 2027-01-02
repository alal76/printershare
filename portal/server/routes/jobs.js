// Beta test version v1.3.0
'use strict';

/**
 * @module server/routes/jobs
 * @description Unified job-status endpoint for the dashboard.
 *
 *   GET /api/v1/jobs
 *     → { print: { jobs: [...] }, scan: { active, queued, ... } }
 *
 * Print jobs come from `lpstat -W not-completed` (active + held).
 * Scan jobs come from the in-process DeviceLock telemetry — there is no
 * persistent queue for scans because scanservjs/airsane scan synchronously.
 */

const router = require('express').Router();
const { spawnSync } = require('node:child_process');
const { getJobStatus } = require('../lib/device-lock');
const { cupsCmd } = require('../lib/deployment');

/**
 * Run `lpstat` (via cupsCmd, which prefixes `docker exec` in Docker mode)
 * with an argv array — no shell.
 * @param {string[]} args lpstat arguments
 * @param {number} [timeout] ms
 * @returns {string} trimmed stdout, or '' on any failure (CUPS down etc.)
 */
function runLpstat(args, timeout = 5_000) {
  const { cmd, args: cmdArgs } = cupsCmd(['lpstat', ...args]);
  const r = spawnSync(cmd, cmdArgs, { encoding: 'utf8', timeout });
  if (r.status !== 0) return '';
  return (r.stdout || '').trim();
}

/**
 * Parse one `lpstat -W …` output line
 * ("Office_Laser-42  alice  102400  Mon 01 Jan 2027 10:00:00 AM UTC").
 * A trailing completed/aborted/canceled word overrides `defaultState`.
 * @param {string} line
 * @param {string} defaultState state to assume when none is printed
 * @returns {null | { id: string, name: string, state: string, size: number, created: string }}
 *          null for lines that don't match the expected layout
 */
function parsePrintLine(line, defaultState) {
  const m = /^(\S+)-(\d+)\s+\S+\s+(\d+)\s+(.+?)(?:\s+(completed|aborted|canceled))?$/.exec(line.trim());
  if (!m) return null;
  let state = defaultState;
  const word = (m[5] || '').toLowerCase();
  if (word === 'aborted')   state = 'failed';
  if (word === 'canceled')  state = 'canceled';
  if (word === 'completed') state = 'completed';
  return {
    id:      `${m[1]}-${m[2]}`,
    name:    `${m[1]} #${m[2]}`,
    state,
    size:    Number.parseInt(m[3], 10) || 0,
    created: m[4].trim(),
  };
}

/** @returns {Array<object>} active + held print jobs (see parsePrintLine). */
function listPrintJobs() {
  const out = runLpstat(['-W', 'not-completed']);
  if (!out) return [];
  return out
    .split('\n')
    .map(l => parsePrintLine(l, 'processing'))
    .filter(Boolean);
}

/**
 * GET /api/v1/jobs — combined print + scan job status for the dashboard.
 * Read-only; requires a session (app.js middleware).
 * @returns 200 `{ print: { jobs, count }, scan }`; 500 `{error}` only if
 *          the lock telemetry throws (lpstat failures just yield no jobs).
 */
router.get('/', (_req, res) => {
  try {
    const print = listPrintJobs();
    const scan = getJobStatus();
    res.json({
      print: { jobs: print, count: print.length },
      scan,
    });
  } catch (err) {
    res.status(500).json({ error: String(err.message) });
  }
});

module.exports = router;
