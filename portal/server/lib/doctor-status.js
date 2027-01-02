'use strict';
/**
 * @module lib/doctor-status
 * @description Reads the status file written by scripts/printershare-doctor.sh (native
 * installs) and maps it onto the portal's health-service shape, so the UI can
 * show "printer switched off or disconnected" / "scanner unavailable" next to
 * the other service dots — and the self-repairs the doctor applied.
 *
 * Consumed by routes/health.js. The file is written by a root-owned systemd
 * timer (printershare-doctor.timer); the portal only ever reads it, so a
 * missing/corrupt file simply means "no doctor data" (Docker installs never
 * have one).
 */
const fs = require('node:fs');

const DEFAULT_FILE = '/var/lib/printershare/doctor.json';
const MAX_AGE_MS = 15 * 60 * 1000; // doctor runs every 2 min; older = stale

// Map the doctor's device vocabulary onto the portal's health-service status
// vocabulary (the values StatusBadge understands).
const DEVICE_STATUS = { online: 'ok', offline: 'offline', error: 'error', not_configured: 'disabled', unknown: 'unknown' };

/**
 * Parse the doctor status file into health-service entries.
 *
 * A report older than MAX_AGE_MS is treated as stale: device statuses become
 * 'unknown' (we must not claim "online" from a self-check that stopped
 * running) and `doctor.stale` is set so the UI can say so.
 *
 * @param {string} [file] path to doctor.json (env DOCTOR_STATUS_FILE, else
 *                        DEFAULT_FILE); injectable for tests
 * @param {number} [now]  current epoch ms; injectable for tests
 * @returns {null | { printer: object, scanner: object, doctor: object }}
 *          null when the file is missing or not valid JSON (never throws).
 *          `doctor.problems` contains only checks with status
 *          fail/warn/offline.
 */
function readDoctorStatus(file = process.env.DOCTOR_STATUS_FILE || DEFAULT_FILE, now = Date.now()) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  const checkedAt = Date.parse(raw.checked_at);
  const stale = !Number.isFinite(checkedAt) || now - checkedAt > MAX_AGE_MS;
  // Normalise one device block ({status, message}) from the file.
  const dev = (d) => {
    if (stale || !d) return { status: 'unknown', latency_ms: 0, message: stale ? 'self-check not run recently' : '' };
    return { status: DEVICE_STATUS[d.status] ?? 'unknown', latency_ms: 0, message: d.message ?? '' };
  };
  return {
    printer: dev(raw.printer),
    scanner: dev(raw.scanner),
    doctor: {
      overall: stale ? 'unknown' : (raw.overall ?? 'unknown'),
      checked_at: raw.checked_at ?? null,
      stale,
      fixes_applied: Array.isArray(raw.fixes_applied) ? raw.fixes_applied : [],
      problems: (raw.checks ?? []).filter(c => ['fail', 'warn', 'offline'].includes(c.status)),
    },
  };
}

module.exports = { readDoctorStatus, DEFAULT_FILE, MAX_AGE_MS };
