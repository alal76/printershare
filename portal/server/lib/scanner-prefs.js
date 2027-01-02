// Beta test version v1.3.0
'use strict';

/**
 * @module lib/scanner-prefs
 * @description Persists the user's chosen "default scanner" device id.
 *
 * SANE/scanservjs has no native concept of a default device — unlike CUPS,
 * which tracks a default printer via `lpadmin -d`. When more than one
 * scanner is attached, scanservjs' `/api/v1/context` simply returns
 * whatever it enumerates first, which is not stable across reboots or
 * USB re-enumeration. This module lets the portal remember an explicit
 * choice and prefer it when present.
 *
 * Storage: `$PORTAL_DATA_DIR/scanner-prefs.json` (default /app/data), a tiny
 * JSON file `{ "defaultScanner": "<sane device id>" | null }`. Used by the
 * device and scan routes to pick the scanner when none is specified.
 */

const fs   = require('node:fs');
const path = require('node:path');

/** @returns {string} absolute path of the prefs JSON file (env read per call so tests can override). */
function prefsPath() {
  const dataDir = process.env.PORTAL_DATA_DIR || '/app/data';
  return path.join(dataDir, 'scanner-prefs.json');
}

/**
 * Read the prefs file; a missing or corrupt file yields the empty default.
 * @returns {{ defaultScanner: string | null }}
 */
function readPrefs() {
  try {
    return JSON.parse(fs.readFileSync(prefsPath(), 'utf8'));
  } catch {
    return { defaultScanner: null };
  }
}

/**
 * Persist the default scanner (falsy clears it). Creates the data directory
 * if needed. The value is stored verbatim; callers are responsible for
 * validating it.
 * @param {string | null} device SANE device id, e.g. "airscan:e0:Office MFP"
 * @throws {Error} on filesystem errors (e.g. read-only data dir)
 */
function setDefaultScanner(device) {
  const dataDir = process.env.PORTAL_DATA_DIR || '/app/data';
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(prefsPath(), JSON.stringify({ defaultScanner: device || null }, null, 2));
}

/**
 * @returns {string | null} the remembered default scanner id, or null if none set.
 */
function getDefaultScanner() {
  return readPrefs().defaultScanner ?? null;
}

module.exports = { getDefaultScanner, setDefaultScanner };
