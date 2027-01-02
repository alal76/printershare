// Beta test version v1.3.0
/**
 * Remote use: AirPrint profiles (lib/mobileconfig), Tailscale host
 * detection (lib/tailscale), the ?via=tailscale variants of the setup
 * routes, and rclone remotes written without argv (lib/rclone-config).
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { describe, it, expect, afterEach } from 'vitest';

const req = createRequire(import.meta.url);
const request = req('supertest');
const express = req('express');
const M = req('../../../server/lib/mobileconfig');
const T = req('../../../server/lib/tailscale');
const S = req('../../../server/lib/setup-scripts');
const R = req('../../../server/lib/rclone-config');
const { createSetupRouter } = req('../../../server/routes/setup');

const TS_NAME = ['printershare', 'tail1234', 'ts', 'net'].join('.');
const tsStatus = (over: Record<string, unknown> = {}) => JSON.stringify({
  BackendState: 'Running',
  Self: { DNSName: `${TS_NAME}.`, TailscaleIPs: ['fd7a:115c:a1e0::1'] },
  ...over,
});

describe('AirPrint .mobileconfig', () => {
  const base = { queue: 'Office_Laser', host: 'printershare.local', displayName: 'Office Laser' };

  it('has the com.apple.airprint payload with host, resource path and port', () => {
    const xml = M.generateAirPrintProfile(base);
    expect(xml).toMatch(/^<\?xml version="1.0" encoding="UTF-8"\?>\n<!DOCTYPE plist/);
    expect(xml).toContain('<string>com.apple.airprint</string>');
    expect(xml).toContain('<key>IPAddress</key>\n          <string>printershare.local</string>');
    expect(xml).toContain('<key>ResourcePath</key>\n          <string>printers/Office_Laser</string>');
    expect(xml).toContain('<key>Port</key>\n          <integer>631</integer>');
    expect(xml).toContain('<key>ForceTLS</key>\n          <false/>');
    expect(xml).toContain('<string>Configuration</string>');
  });

  it('is well-formed: balanced tags, one root dict', () => {
    const xml = M.generateAirPrintProfile({ ...base, forceTls: true, variant: 'tailscale', host: TS_NAME });
    const body = xml.replace(/^<\?xml[^>]*>\n<!DOCTYPE[^>]*>\n/, '');
    const stack: string[] = [];
    for (const m of body.matchAll(/<(\/?)([a-z]+)[^>]*?(\/?)>/g)) {
      if (m[3]) continue;
      if (m[1]) expect(stack.pop()).toBe(m[2]); else stack.push(m[2]);
    }
    expect(stack).toEqual([]);
    expect(xml).toContain('<true/>');
    expect(xml).toContain('(Tailscale)');
  });

  it('XML-escapes the display name and rejects control characters', () => {
    const xml = M.generateAirPrintProfile({ ...base, displayName: 'R&D <2nd> "floor"' });
    expect(xml).toContain('R&amp;D &lt;2nd&gt; &quot;floor&quot;');
    expect(xml).not.toMatch(/R&D/);
    expect(() => M.generateAirPrintProfile({ ...base, displayName: 'a\u0000b' })).toThrow();
  });

  it.each([
    [{ queue: '../etc' }], [{ host: 'evil host' }], [{ host: 'a:631' }], [{ port: 0 }], [{ port: 70000 }], [{ variant: 'wan' }],
  ])('rejects %j', (over) => {
    expect(() => M.generateAirPrintProfile({ ...base, ...over })).toThrow();
  });

  it('uses stable UUIDs per printer/variant (re-download replaces, not duplicates)', () => {
    const a = M.generateAirPrintProfile(base);
    expect(M.generateAirPrintProfile(base)).toBe(a);
    const uuids = [...a.matchAll(/<key>PayloadUUID<\/key>\n\s*<string>([^<]+)</g)].map(m => m[1]);
    expect(uuids).toHaveLength(2);
    for (const u of uuids) expect(u).toMatch(/^[0-9A-F]{8}-[0-9A-F]{4}-5[0-9A-F]{3}-[89AB][0-9A-F]{3}-[0-9A-F]{12}$/);
    expect(M.generateAirPrintProfile({ ...base, variant: 'tailscale' })).not.toContain(uuids[0]);
  });

  it('accepts IPv6 addresses without brackets in IPAddress', () => {
    expect(M.generateAirPrintProfile({ ...base, host: '[fd00::5]' })).toContain('<string>fd00::5</string>');
  });
});

describe('Tailscale host', () => {
  it('parses status JSON (MagicDNS name without trailing dot)', () => {
    expect(T.parseTailscaleStatus(tsStatus())).toEqual({ connected: true, ip: 'fd7a:115c:a1e0::1', dnsName: TS_NAME });
    expect(T.parseTailscaleStatus(tsStatus({ BackendState: 'NeedsLogin' })).dnsName).toBeNull();
    expect(T.parseTailscaleStatus('not json')).toEqual({ connected: false, ip: null, dnsName: null });
    expect(T.parseTailscaleStatus(tsStatus({ Self: { DNSName: 'bad name;rm.' } })).dnsName).toBeNull();
  });

  it('prefers PRINTERSHARE_TAILSCALE_HOST, then MagicDNS, then the tailnet IP', () => {
    const status = T.parseTailscaleStatus(tsStatus());
    expect(T.tailscaleClientHost({ configured: 'printers.example.ts.net:8631', status, parseHost: S.parseHost }))
      .toEqual({ hostname: 'printers.example.ts.net', port: 8631, source: 'config' });
    expect(T.tailscaleClientHost({ configured: 'bad host', status, parseHost: S.parseHost })).toBeNull();
    expect(T.tailscaleClientHost({ status, parseHost: S.parseHost })).toMatchObject({ hostname: TS_NAME, source: 'magicdns' });
    expect(T.tailscaleClientHost({ status: { ...status, dnsName: null }, parseHost: S.parseHost }))
      .toMatchObject({ hostname: '[fd7a:115c:a1e0::1]', source: 'ip' });
    expect(T.tailscaleClientHost({ status: { connected: false, ip: null, dnsName: null }, parseHost: S.parseHost })).toBeNull();
  });
});

function setupApp(status = T.parseTailscaleStatus(tsStatus())) {
  const app = express();
  app.use('/api/v1/setup', createSetupRouter({
    listQueues: () => [{ name: 'Office_Laser', info: 'Office <Laser>', makeModel: '', location: '', shared: true }],
    listScanners: async () => [],
    fetchPpd: async () => null,
    tailscaleStatus: () => status,
  }));
  return app;
}

describe('setup routes over Tailscale', () => {
  afterEach(() => { delete process.env.PRINTERSHARE_TAILSCALE_HOST; delete process.env.GUEST_PRINTING; });

  it('GET /setup reports the tailnet host and builds every URL for it with via=tailscale', async () => {
    const lan = await request(setupApp()).get('/api/v1/setup').set('Host', 'printershare.local');
    expect(lan.body.via).toBe('lan');
    expect(lan.body.tailscale).toEqual({ available: true, host: TS_NAME, source: 'magicdns' });
    expect(lan.body.printers[0].urls.mobileconfig).toBe('http://printershare.local/api/v1/setup/printers/Office_Laser/airprint.mobileconfig');

    const ts = await request(setupApp()).get('/api/v1/setup?via=tailscale').set('Host', 'printershare.local');
    expect(ts.body.via).toBe('tailscale');
    const u = ts.body.printers[0].urls;
    expect(u.ipp).toBe(`ipp://${TS_NAME}:631/printers/Office_Laser`);
    expect(u.installSh).toBe(`http://${TS_NAME}/api/v1/setup/printers/Office_Laser/install.sh?via=tailscale`);
  });

  it('409 with via=tailscale when Tailscale is down and nothing is configured', async () => {
    const res = await request(setupApp({ connected: false, ip: null, dnsName: null })).get('/api/v1/setup?via=tailscale').set('Host', 'printershare.local');
    expect(res.status).toBe(409);
  });

  it('installers downloaded with via=tailscale point at the tailnet host', async () => {
    const res = await request(setupApp()).get('/api/v1/setup/printers/Office_Laser/install.sh?via=tailscale').set('Host', 'printershare.local');
    expect(res.status).toBe(200);
    expect(res.text).toContain(`ipp://${TS_NAME}:631/printers/Office_Laser`);
    expect(res.text).not.toContain('printershare.local');
  });

  it('serves the AirPrint profile (LAN and Tailscale), ForceTLS follows guest printing', async () => {
    const lan = await request(setupApp()).get('/api/v1/setup/printers/Office_Laser/airprint.mobileconfig').set('Host', 'printershare.local');
    expect(lan.status).toBe(200);
    expect(lan.headers['content-type']).toContain('application/x-apple-aspen-config');
    expect(lan.headers['content-disposition']).toContain('PrinterShare-Office_Laser.mobileconfig');
    expect(lan.text).toContain('<string>printershare.local</string>');
    expect(lan.text).toContain('Office &lt;Laser&gt;');
    expect(lan.text).toContain('<true/>'); // guest printing off → auth → IPPS

    process.env.GUEST_PRINTING = 'true';
    process.env.PRINTERSHARE_TAILSCALE_HOST = 'printers.example.ts.net';
    const ts = await request(setupApp()).get('/api/v1/setup/printers/Office_Laser/airprint.mobileconfig?via=tailscale').set('Host', 'printershare.local');
    expect(ts.headers['content-disposition']).toContain('-tailscale.mobileconfig');
    expect(ts.text).toContain('<string>printers.example.ts.net</string>');
    expect(ts.text).toContain('<key>ForceTLS</key>\n          <false/>');
  });

  it('404 for unknown printers, 400 for bad queue names', async () => {
    expect((await request(setupApp()).get('/api/v1/setup/printers/Nope/airprint.mobileconfig').set('Host', 'printershare.local')).status).toBe(404);
    expect((await request(setupApp()).get('/api/v1/setup/printers/bad%20name/airprint.mobileconfig').set('Host', 'printershare.local')).status).toBe(400);
  });
});

describe('rclone remotes without argv', () => {
  const fakeToken = () => JSON.stringify({ access_token: 'x'.repeat(12), token_type: 'Bearer', expiry: '2030-01-01T00:00:00Z' });

  it('upsertRemote replaces only its section', () => {
    const before = '[keep]\ntype = local\n\n[gdrive]\ntype = drive\ntoken = old\n\n[other]\ntype = s3\n';
    const after = R.upsertRemote(before, 'gdrive', { type: 'drive', token: '{"a":1}' });
    expect(after).toContain('[keep]\ntype = local');
    expect(after).toContain('[other]\ntype = s3');
    expect(after).not.toContain('token = old');
    expect(after.match(/\[gdrive\]/g)).toHaveLength(1);
    expect(R.upsertRemote(after, 'gdrive', { type: 'drive', token: '{"a":1}' })).toBe(after);
  });

  it('rejects injection via names, keys or values', () => {
    expect(() => R.upsertRemote('', 'a]\n[b', { type: 'drive' })).toThrow();
    expect(() => R.upsertRemote('', 'gdrive', { 'type\nx': 'drive' })).toThrow();
    expect(() => R.upsertRemote('', 'gdrive', { token: 'a\n[evil]' })).toThrow();
    expect(() => R.normaliseToken('not json')).toThrow();
    expect(R.normaliseToken('{\n "a": 1\n}')).toBe('{"a":1}');
  });

  it('writeRemote writes a 0600 file atomically', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-rclone-'));
    const file = path.join(dir, 'sub', 'rclone.conf');
    R.writeRemote('gdrive', { type: 'drive', token: R.normaliseToken(fakeToken()) }, { file });
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(file, 'utf8')).toContain('[gdrive]\ntype = drive\ntoken = {"access_token"');
    expect(fs.readdirSync(path.dirname(file))).toEqual(['rclone.conf']); // no temp leftovers
  });

  it('POST /wizard/rclone-auth writes the config file and never spawns rclone with the token', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-rclone-'));
    process.env.RCLONE_CONFIG = path.join(dir, 'rclone.conf');
    const cp = req('node:child_process');
    const seen: string[][] = [];
    const origSpawn = cp.spawn; const origExecFileSync = cp.execFileSync;
    // Record argv of any child process started while handling the request.
    cp.spawn = (cmd: string, args: string[], ...rest: unknown[]) => { seen.push([cmd, ...args]); return origSpawn(cmd, args, ...rest); };
    cp.execFileSync = (cmd: string, args: string[], ...rest: unknown[]) => { seen.push([cmd, ...(args || [])]); return origExecFileSync(cmd, args, ...rest); };
    try {
      const app = express();
      app.use(express.json());
      app.use('/api/v1/wizard', req('../../../server/routes/wizard'));
      const token = fakeToken();
      const res = await request(app).post('/api/v1/wizard/rclone-auth').send({ provider: 'gdrive', token });
      expect(res.status).toBe(200);
      expect(fs.readFileSync(process.env.RCLONE_CONFIG!, 'utf8')).toContain('"access_token"');
      expect(fs.statSync(process.env.RCLONE_CONFIG!).mode & 0o777).toBe(0o600);
      for (const argv of seen) expect(argv.join(' ')).not.toContain('access_token');
      const bad = await request(app).post('/api/v1/wizard/rclone-auth').send({ provider: 'gdrive', token: 'nope' });
      expect(bad.status).toBe(400);
    } finally {
      cp.spawn = origSpawn; cp.execFileSync = origExecFileSync;
      delete process.env.RCLONE_CONFIG;
    }
  });
});

describe('settings: PRINTERSHARE_TAILSCALE_HOST validation', () => {
  const { sanitizePatch } = req('../../../server/routes/settings');

  it('accepts a MagicDNS name, an IP, or empty', () => {
    expect(sanitizePatch({ PRINTERSHARE_TAILSCALE_HOST: TS_NAME })).toEqual({ PRINTERSHARE_TAILSCALE_HOST: TS_NAME });
    expect(sanitizePatch({ PRINTERSHARE_TAILSCALE_HOST: '192.168.1.10' })).toEqual({ PRINTERSHARE_TAILSCALE_HOST: '192.168.1.10' });
    expect(sanitizePatch({ PRINTERSHARE_TAILSCALE_HOST: '' })).toEqual({ PRINTERSHARE_TAILSCALE_HOST: '' });
  });

  it('rejects ports, URLs and injection attempts', () => {
    for (const bad of [`${TS_NAME}:631`, `http://${TS_NAME}`, 'a b', 'host;reboot', '<x>']) {
      expect(() => sanitizePatch({ PRINTERSHARE_TAILSCALE_HOST: bad }), bad).toThrow(/PRINTERSHARE_TAILSCALE_HOST/);
    }
  });
});
