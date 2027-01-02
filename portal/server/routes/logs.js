// Beta test version v1.3.0
'use strict';

/**
 * @module server/routes/logs
 * @description Live log viewer backend, mounted at /api/v1/logs (session
 * auth required via app.js). Streams a service's logs to the browser as
 * Server-Sent Events. The actual log source is chosen by lib/deployment:
 * `docker logs -f` in Docker mode, `journalctl -f -u <unit>` natively.
 */

const router = require('express').Router();
const { streamLogs, SERVICE_MAP } = require('../lib/deployment');

// Accept both logical names (`cups`) and legacy container names (`ps-cups`)
// for back-compat with the existing API surface.
const ALIAS = {};
for (const name of Object.keys(SERVICE_MAP)) {
  ALIAS[name] = name;
  if (SERVICE_MAP[name].container) ALIAS[SERVICE_MAP[name].container] = name;
}

/**
 * GET /api/v1/logs/:service — SSE stream of follow logs (docker logs or journalctl)
 *
 * @param {string} req.params.service logical service name or its legacy
 *        container name; must be a key of ALIAS (allow-list), so arbitrary
 *        unit/container names can never reach the spawned command.
 * @param {string} [req.query.lines=200] number of backlog lines to send first
 * @returns 400 JSON `{error}` for an unknown service; otherwise a
 *          `text/event-stream` where each event is `data: {"line": "..."}`.
 *          Spawn failures are sent as a single "ERROR: …" event before the
 *          stream closes. The child process is killed when the client
 *          disconnects, so abandoned viewers don't leak `-f` processes.
 */
router.get('/:service', (req, res) => {
  const { service } = req.params;
  const logical = ALIAS[service];
  if (!logical) {
    return res.status(400).json({ error: 'Unknown service' });
  }

  // NaN for non-numeric input; streamLogs passes it as a separate argv element
  // (no shell), so the worst case is the tool rejecting the value.
  const lines = Number.parseInt(req.query.lines || '200', 10);

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');

  let child;
  try {
    child = streamLogs(logical, lines);
  } catch (err) {
    res.write(`data: ${JSON.stringify({ line: `ERROR: ${err.message}` })}\n\n`);
    return res.end();
  }

  const send = data => res.write(`data: ${JSON.stringify({ line: data })}\n\n`);

  child.stdout.on('data', d => send(d.toString()));
  child.stderr.on('data', d => send(d.toString()));
  child.on('close', ()  => res.end());

  req.on('close', () => child.kill());
});

module.exports = router;
