'use strict';

/**
 * @module server/routes/scanner-button
 * @description POST /api/v1/scanner-button — called by scanbd's action script
 * (scripts/scanbd/printershare-button.sh) when a physical scanner button is
 * pressed. Not session-authenticated (app.js lets it through); instead the
 * request must carry the per-install token from
 * `$PORTAL_DATA_DIR/scanner-button.token` in `X-PrinterShare-Button-Token`.
 *
 * Body: `{ button: "<sane option name or printershare_<name>>" }`
 *
 * The scan runs synchronously (scanbd stops polling the device while its
 * script runs, so the scanner is free until this request answers);
 * post-processing and delivery to the destination are queued.
 *
 * @returns 200 `{ ok, file, job }`; 401 bad token; 403 buttons disabled;
 *          404 unmapped button / unknown preset; 409 a button scan is already
 *          running; scanservjs' status on scan errors
 */

const router = require('express').Router();
const buttons = require('../lib/scanner-buttons');
const presets = require('../lib/scan-presets');
const scans = require('./scans');
const { makeLogger } = require('../lib/logger');

const log = makeLogger('scanner-button');
let busy = false;

router.post('/', async (req, res) => {
  if (!buttons.checkToken(req.get('x-printershare-button-token'))) {
    return res.status(401).json({ error: 'Invalid button token' });
  }
  const config = buttons.readConfig();
  if (!config.enabled) return res.status(403).json({ error: 'Scanner buttons are disabled' });
  const action = buttons.findAction(config, req.body?.button);
  if (!action) return res.status(404).json({ error: 'Button is not mapped' });
  const preset = presets.getPreset(action.presetId);
  if (!preset) return res.status(404).json({ error: 'Mapped preset no longer exists' });
  if (busy) return res.status(409).json({ error: 'A button scan is already running' });

  busy = true;
  try {
    log.info(`button "${action.button}" → preset ${preset.id}, destination ${action.destination}`);
    const { request, processing } = presets.scanRequestFromPreset(preset);
    const result = await scans.runScan(request, { preferredDevice: config.device || undefined });
    const file = scans.scannedFileName(result.body);
    if (result.status >= 300 || !file) {
      log.warn(`button scan failed: HTTP ${result.status}`);
      return res.status(result.status >= 300 ? result.status : 502).json({ error: 'Scan failed', detail: result.body });
    }
    const dir = buttons.destinationDir(action, scans.SCANS_PATH);
    const label = action.destination === 'folder' ? `Scans/${action.folder}` : action.destination === 'paperless' ? 'Paperless' : 'Scans';
    const job = scans.enqueueProcessing(file, processing, { source: 'button', destination: dir ? { dir, label } : null });
    return res.json({ ok: true, file, job: job ? { id: job.id, status: job.status } : null });
  } catch (err) {
    log.warn(`button scan error: ${err.message}`);
    return res.status(500).json({ error: String(err.message).slice(0, 300) });
  } finally {
    busy = false;
  }
});

module.exports = router;
