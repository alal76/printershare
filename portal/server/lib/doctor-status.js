'use strict';
/**
 * Reads the status file written by scripts/printershare-doctor.sh (native
 * installs) and maps it onto the portal's health-service shape, so the UI can
 * show "printer switched off or disconnected" / "scanner unavailable" next to
 * the other service dots — and the self-repairs the doctor applied.
 */
const fs = require('node:fs');

const DEFAULT_FILE = '/var/lib/printershare/doctor.json';
const MAX_AGE_MS = 15 * 60 * 1000; // doctor runs every 2 min; older = stale

const DEVICE_STATUS = { online: 'ok', offline: 'offline', error: 'error', not_configured: 'disabled', unknown: 'unknown' };

/**
 * @param {string} [file]
 * @param {number} [now]
 * @returns {null | { printer: object, scanner: object, doctor: object }}
 */
function readDoctorStatus(file = process.env.DOCTOR_STATUS_FILE || DEFAULT_FILE, now = Date.now()) {
  let raw;
  try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; }
  const checkedAt = Date.parse(raw.checked_at);
  const stale = !Number.isFinite(checkedAt) || now - checkedAt > MAX_AGE_MS;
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
