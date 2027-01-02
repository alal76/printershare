'use strict';

/**
 * @module satellite/state
 * @description Persistent satellite state in `$SATELLITE_STATE_DIR/state.json`
 * (directory 0700, file 0600, atomic replace): the per-satellite id and
 * long-lived secret received at pairing, and the relay ports assigned to
 * auto-shared printers (so they stay stable across restarts).
 */

const fs = require('node:fs');
const path = require('node:path');

/**
 * @typedef {{ id: string|null, secret: string|null, pairedAt: string|null, sharePorts: Record<string, number> }} SatelliteState
 */

/** @returns {SatelliteState} */
function emptyState() {
  return { id: null, secret: null, pairedAt: null, sharePorts: {} };
}

/**
 * Read the state file; missing or corrupt → empty state.
 * @param {string} dir
 * @returns {SatelliteState}
 */
function readState(dir) {
  try {
    const s = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'));
    return { ...emptyState(), ...s, sharePorts: s && typeof s.sharePorts === 'object' && s.sharePorts ? s.sharePorts : {} };
  } catch {
    return emptyState();
  }
}

/**
 * Write the state file atomically with owner-only permissions.
 * @param {string} dir
 * @param {SatelliteState} state
 */
function writeState(dir, state) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'state.json');
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'w' });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

module.exports = { emptyState, readState, writeState };
