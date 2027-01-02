// Beta test version v1.3.0
/**
 * Route tests for server/routes/setup.js (with injected CUPS/SANE providers)
 * plus driver-file serving and path-traversal protection.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';

const req = createRequire(import.meta.url);
const request = req('supertest');
const express = req('express');
const { createSetupRouter, parseLpoptions } = req('../../../server/routes/setup');

const QUEUES = [
  { name: 'Samsung_SCX-3400', info: 'Samsung SCX-3400', makeModel: 'Samsung SCX-3400 Series', location: '', shared: true },
  { name: 'Xerox_WC3025', info: 'Xerox', makeModel: 'Xerox WorkCentre 3025', location: '', shared: true },
];

let driversDir: string;

function makeApp(fetchPpd = async () => null as string | null) {
  const app = express();
  app.use('/api/v1/setup', createSetupRouter({
    listQueues:   () => QUEUES,
    listScanners: async () => [{ device: 'airscan:e0:Samsung', vendor: 'Samsung', model: 'SCX-3400', type: 'eSCL' }],
    fetchPpd,
  }));
  return app;
}

beforeAll(() => {
  driversDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-drivers-'));
  fs.mkdirSync(path.join(driversDir, 'Samsung_SCX-3400', 'windows'), { recursive: true });
  fs.writeFileSync(path.join(driversDir, 'Samsung_SCX-3400', 'windows', 'SCX3400_Win.exe'), 'MZfake');
  fs.writeFileSync(path.join(driversDir, 'secret.txt'), 'outside queue dir');
  // A symlink pointing outside DRIVERS_DIR must never be served.
  try { fs.symlinkSync('/etc/hosts', path.join(driversDir, 'Samsung_SCX-3400', 'windows', 'hosts.txt')); } catch { /* ignore */ }
  process.env.DRIVERS_DIR = driversDir;
  delete process.env.PRINTERSHARE_HOST;
});

afterAll(() => {
  fs.rmSync(driversDir, { recursive: true, force: true });
  delete process.env.DRIVERS_DIR;
});

describe('GET /api/v1/setup', () => {
  it('lists printers with per-OS URLs built from the Host header', async () => {
    const res = await request(makeApp()).get('/api/v1/setup').set('Host', 'printershare.local')
      .set('User-Agent', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)');
    expect(res.status).toBe(200);
    expect(res.body.detectedOs).toBe('windows');
    expect(res.body.printers).toHaveLength(2);
    const p = res.body.printers[0];
    expect(p.urls.ipp).toBe('ipp://printershare.local:631/printers/Samsung_SCX-3400');
    expect(p.urls.installPs1).toBe('http://printershare.local/api/v1/setup/printers/Samsung_SCX-3400/install.ps1');
    expect(p.localDrivers.windows).toEqual(['SCX3400_Win.exe']);
    expect(p.vendorDrivers[0].url).toMatch(/^https:\/\//);
    expect(res.body.printers[1].vendorDrivers[0].url).toMatch(/xerox/);
    expect(res.body.scanners[0].model).toBe('SCX-3400');
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('rejects a malicious Host header', async () => {
    const res = await request(makeApp()).get('/api/v1/setup').set('Host', "evil.com/'$(id)");
    expect(res.status).toBe(400);
  });

  it('prefers PRINTERSHARE_HOST over the Host header', async () => {
    process.env.PRINTERSHARE_HOST = '192.168.1.10';
    try {
      const res = await request(makeApp()).get('/api/v1/setup').set('Host', 'other.example');
      expect(res.body.printers[0].urls.http).toBe('http://192.168.1.10:631/printers/Samsung_SCX-3400');
    } finally {
      delete process.env.PRINTERSHARE_HOST;
    }
  });
});

describe('installer downloads', () => {
  it.each([
    ['install.sh', /IPP_URI='ipp:\/\/printershare\.local:631\/printers\/Samsung_SCX-3400'/],
    ['install.ps1', /Microsoft PS Class Driver/],
    ['install.bat', /ExecutionPolicy Bypass/],
  ])('serves %s as an attachment', async (file, pattern) => {
    const res = await request(makeApp()).get(`/api/v1/setup/printers/Samsung_SCX-3400/${file}`).set('Host', 'printershare.local');
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="printershare-Samsung_SCX-3400\./);
    expect(res.text).toMatch(pattern);
  });

  it('400 for invalid queue names, 404 for unknown queues', async () => {
    const app = makeApp();
    expect((await request(app).get("/api/v1/setup/printers/a'b/install.sh").set('Host', 'h')).status).toBe(400);
    expect((await request(app).get('/api/v1/setup/printers/%24(id)/install.ps1').set('Host', 'h')).status).toBe(400);
    expect((await request(app).get('/api/v1/setup/printers/Nope/install.sh').set('Host', 'h')).status).toBe(404);
  });

  it('serves the PPD only when CUPS returns one', async () => {
    const none = await request(makeApp()).get('/api/v1/setup/printers/Samsung_SCX-3400/ppd').set('Host', 'h');
    expect(none.status).toBe(404);
    const ok = await request(makeApp(async () => '*PPD-Adobe: "4.3"\n')).get('/api/v1/setup/printers/Samsung_SCX-3400/ppd').set('Host', 'h');
    expect(ok.status).toBe(200);
    expect(ok.text).toMatch(/^\*PPD-Adobe/);
  });
});

describe('driver file serving', () => {
  it('serves a file from DRIVERS_DIR/<queue>/<os>/', async () => {
    const res = await request(makeApp()).get('/api/v1/setup/printers/Samsung_SCX-3400/drivers/windows/SCX3400_Win.exe');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/octet-stream/);
    expect(res.headers['content-disposition']).toMatch(/attachment/);
  });

  it.each([
    '/api/v1/setup/printers/Samsung_SCX-3400/drivers/windows/..%2F..%2Fsecret.txt',
    '/api/v1/setup/printers/..%2F/drivers/windows/secret.txt',
    '/api/v1/setup/printers/Samsung_SCX-3400/drivers/..%2F..%2F/secret.txt',
    '/api/v1/setup/printers/Samsung_SCX-3400/drivers/windows/%2Fetc%2Fpasswd',
    '/api/v1/setup/printers/Samsung_SCX-3400/drivers/beos/SCX3400_Win.exe',
  ])('blocks traversal: %s', async (url) => {
    const res = await request(makeApp()).get(url);
    expect([400, 404]).toContain(res.status);
    expect(res.text).not.toContain('outside queue dir');
  });

  it('never follows a symlink out of DRIVERS_DIR', async () => {
    const res = await request(makeApp()).get('/api/v1/setup/printers/Samsung_SCX-3400/drivers/windows/hosts.txt');
    expect([400, 404]).toContain(res.status);
  });

  it('404 for missing files', async () => {
    const res = await request(makeApp()).get('/api/v1/setup/printers/Samsung_SCX-3400/drivers/linux/none.deb');
    expect(res.status).toBe(404);
  });
});

describe('parseLpoptions', () => {
  it('parses quoted and bare values', () => {
    expect(parseLpoptions("printer-info='Office Laser' printer-is-shared=true printer-make-and-model='Samsung SCX-3400 Series'"))
      .toMatchObject({ 'printer-info': 'Office Laser', 'printer-is-shared': 'true', 'printer-make-and-model': 'Samsung SCX-3400 Series' });
  });
});
