'use strict';

/**
 * @module satellite/status-server
 * @description The satellite's tiny read-only status server (node:http):
 *   GET /          minimal HTML status page (escaped, no scripts)
 *   GET /api/status JSON snapshot (no secrets: never the pairing token/secret)
 *   GET /healthz   200 when healthy, 503 otherwise (Docker/systemd health checks)
 * Anything else: 404; non-GET/HEAD: 405.
 */

const http = require('node:http');

/**
 * HTML-escape text.
 * @param {unknown} s
 * @returns {string}
 */
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * Render the status page.
 * @param {ReturnType<import('./index').Satellite['prototype']['snapshot']>} s
 * @returns {string}
 */
function renderStatusHtml(s) {
  const rows = (items, cols) => items.length
    ? items.map(i => `<tr>${cols.map(c => `<td>${esc(c(i))}</td>`).join('')}</tr>`).join('')
    : `<tr><td colspan="${cols.length}">none</td></tr>`;
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>PrinterShare satellite</title>
<style>body{font:14px system-ui,sans-serif;margin:1rem;max-width:48rem;color:#1f2937}table{border-collapse:collapse;width:100%;margin:.5rem 0 1rem}
td,th{border-bottom:1px solid #e5e7eb;padding:.3rem;text-align:left;word-break:break-word}.ok{color:#15803d}.bad{color:#b91c1c}</style></head>
<body><h1>PrinterShare satellite: ${esc(s.name)}</h1>
<p>Status: <b class="${s.healthy ? 'ok' : 'bad'}">${s.healthy ? 'healthy' : 'attention needed'}</b>
&middot; main site <code>${esc(s.mainHost)}</code> &middot; ${s.paired ? 'paired' : 'not paired'}
&middot; last contact ${esc(s.lastHeartbeat || 'never')}${s.lastError ? ` &middot; <span class="bad">${esc(s.lastError)}</span>` : ''}</p>
<h2>Relays</h2><table><tr><th>Relay</th><th>Port</th><th>State</th><th>Target</th><th>Connections</th></tr>
${rows(s.relays, [r => r.name, r => r.port, r => (r.ok ? 'listening' : 'down') + (r.lastError ? ` (${r.lastError})` : ''), r => r.target, r => r.connections])}</table>
<h2>Announced on this network</h2><table><tr><th>Name</th><th>Type</th></tr>
${rows(s.announced, [a => a.name, a => a.type])}</table>
<h2>Printers shared with the main site</h2><table><tr><th>Printer</th><th>Relay port</th><th>Current address</th></tr>
${rows(s.shared, [p => p.name, p => p.relayPort, p => p.address ? `${p.address} (${p.via})` : 'not found'])}</table>
<h2>Printers found on this network</h2><table><tr><th>Name</th><th>Address</th></tr>
${rows(s.discovered, [d => d.name, d => d.address || ''])}</table>
</body></html>`;
}

/**
 * Create the status server (not yet listening).
 * @param {() => object} snapshot returns the current status object
 * @returns {http.Server}
 */
function createStatusServer(snapshot) {
  return http.createServer((req, res) => {
    const headers = { 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' };
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { ...headers, Allow: 'GET, HEAD' }); res.end(); return;
    }
    const url = (req.url || '/').split('?')[0];
    const s = snapshot();
    if (url === '/healthz') {
      res.writeHead(s.healthy ? 200 : 503, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ ok: s.healthy }));
    } else if (url === '/api/status') {
      res.writeHead(200, { ...headers, 'Content-Type': 'application/json' });
      res.end(JSON.stringify(s));
    } else if (url === '/') {
      res.writeHead(200, { ...headers, 'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'" });
      res.end(renderStatusHtml(s));
    } else {
      res.writeHead(404, headers); res.end();
    }
  });
}

module.exports = { createStatusServer, renderStatusHtml, esc };
