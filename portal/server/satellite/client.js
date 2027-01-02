'use strict';

/**
 * @module satellite/client
 * @description Minimal JSON client for the main portal's satellite API
 * (node:http/https only). Requests go to `SATELLITE_MAIN_HOST` over the
 * tailnet; responses are capped at 256 KB and time out after 10 s.
 */

const http = require('node:http');
const https = require('node:https');

/**
 * Send one JSON request to the main portal.
 * @param {{ mainHost: string, mainPort: number, mainScheme: 'http'|'https' }} cfg
 * @param {'GET'|'POST'} method
 * @param {string} urlPath e.g. "/api/v1/satellite/heartbeat"
 * @param {object | null} body
 * @param {string | null} [bearer] "<id>.<secret>"
 * @param {{ request?: typeof http.request }} [deps] injectable for tests
 * @returns {Promise<{ status: number, body: any }>}
 */
function callMain(cfg, method, urlPath, body, bearer = null, deps = {}) {
  const mod = cfg.mainScheme === 'https' ? https : http;
  const request = deps.request || mod.request;
  const payload = body ? Buffer.from(JSON.stringify(body)) : null;
  return new Promise((resolve, reject) => {
    const req = request({
      host: cfg.mainHost,
      port: cfg.mainPort,
      method,
      path: urlPath,
      timeout: 10_000,
      headers: {
        Accept: 'application/json',
        ...(payload ? { 'Content-Type': 'application/json', 'Content-Length': payload.length } : {}),
        ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      },
    }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 256 * 1024) { req.destroy(new Error('response too large')); return; }
        chunks.push(c);
      });
      res.on('end', () => {
        let parsed = null;
        try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8') || 'null'); } catch { /* non-JSON */ }
        resolve({ status: res.statusCode || 0, body: parsed });
      });
    });
    req.on('timeout', () => req.destroy(new Error('request timed out')));
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

module.exports = { callMain };
