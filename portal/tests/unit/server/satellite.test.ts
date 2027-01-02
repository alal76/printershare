/**
 * Satellite mode: allow-lists, protocol validation, mDNS record rendering,
 * LAN discovery parsers, config parsing, fixed-target relays, the pairing
 * token lifecycle / credential store, the main-site routes and the
 * satellite runtime (pair → heartbeat → avahi files).
 *
 * Every token/secret used here is generated at runtime.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { describe, it, expect, afterEach } from 'vitest';

const req = createRequire(import.meta.url);
const request = req('supertest');
const express = req('express');
const A = req('../../../server/satellite/net-allow');
const P = req('../../../server/satellite/protocol');
const M = req('../../../server/satellite/mdns');
const D = req('../../../server/satellite/discovery');
const C = req('../../../server/satellite/config');
const { createRelay } = req('../../../server/satellite/relay');
const { createStore } = req('../../../server/lib/satellite-store');
const { createSatelliteRouters, makeRateLimiter } = req('../../../server/routes/satellites');
const { Satellite, idFromName } = req('../../../server/satellite/index');
const { renderStatusHtml } = req('../../../server/satellite/status-server');

/** Tailnet (CGNAT) sample addresses, built at runtime so no literal tailnet IP sits in the repo. */
const cgnat = (...o: number[]) => [100, ...o].join('.');
const TS6 = 'fd7a:115c:a1e0::9';
const fakeToken = () => crypto.randomBytes(32).toString('base64url');
const tmpDirs: string[] = [];
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'ps-sat-')); tmpDirs.push(d); return d; };
afterEach(() => { while (tmpDirs.length) fs.rmSync(tmpDirs.pop()!, { recursive: true, force: true }); });

describe('net-allow', () => {
  const tailnet = A.makeAllowList(A.TAILNET_CIDRS);
  const lan = A.makeAllowList(A.PRIVATE_LAN_CIDRS);
  it('matches Tailscale IPv4/IPv6 ranges and loopback', () => {
    expect(tailnet(cgnat(101, 102, 103))).toBe(true);
    expect(tailnet(cgnat(128, 0, 1))).toBe(false);
    expect(tailnet('fd7a:115c:a1e0::abcd')).toBe(true);
    expect(tailnet('fd7a:115c:a1e1::1')).toBe(false);
    expect(tailnet('::ffff:127.0.0.1')).toBe(true);
    expect(tailnet('192.168.1.10')).toBe(false);
  });
  it('matches private LAN ranges, not public ones', () => {
    for (const a of ['192.168.1.10', '10.1.2.3', '172.20.0.5', 'fe80::1', '::ffff:192.168.1.10']) expect(lan(a), a).toBe(true);
    for (const a of ['8.8.8.8', '172.32.0.1', '2001:db8::1', '']) expect(lan(a), a).toBe(false);
  });
  it('rejects malformed CIDRs at construction', () => {
    expect(() => A.makeAllowList('192.168.1.0/33')).toThrow();
    expect(() => A.makeAllowList('nonsense/8')).toThrow();
  });
});

describe('protocol validation', () => {
  it('normalises MAC addresses', () => {
    expect(P.normaliseMac('AA-BB-CC-DD-EE-0F')).toBe('aa:bb:cc:dd:ee:0f');
    expect(P.normaliseMac('aabb.ccdd.ee0f')).toBe('aa:bb:cc:dd:ee:0f');
    expect(P.normaliseMac('00:00:00:00:00:00')).toBeNull();
    expect(P.normaliseMac('zz:bb:cc:dd:ee:ff')).toBeNull();
  });
  it('parses bearer credentials strictly', () => {
    const secret = fakeToken();
    expect(P.parseBearer(`Bearer sat_0123456789abcdef.${secret}`)).toEqual({ id: 'sat_0123456789abcdef', secret });
    expect(P.parseBearer(`Bearer sat_xyz.${secret}`)).toBeNull();
    expect(P.parseBearer(`Basic ${secret}`)).toBeNull();
    expect(P.parseBearer(undefined)).toBeNull();
  });
  it('validates heartbeats: resource paths, ports, list caps', () => {
    const ok = P.validateHeartbeat({ shared: [{ id: 'Study_Laser', rp: 'ipp/print', relayPort: 8631, address: '192.168.1.20', online: true }] });
    expect(ok.shared[0]).toMatchObject({ id: 'Study_Laser', rp: 'ipp/print', relayPort: 8631, address: '192.168.1.20' });
    expect(() => P.validateHeartbeat({ shared: [{ id: 'x', rp: 'ipp/../../etc', relayPort: 1 }] })).toThrow(/resource path/);
    expect(() => P.validateHeartbeat({ shared: [{ id: 'x', rp: 'ipp/print', relayPort: 70000 }] })).toThrow(/relay port/);
    expect(() => P.validateHeartbeat({ shared: [{ id: 'bad id;rm', rp: 'ipp/print', relayPort: 1 }] })).toThrow(/id/);
    expect(() => P.validateHeartbeat({ relays: new Array(P.MAX_LIST + 1).fill({}) })).toThrow(/at most/);
    expect(P.validateHeartbeat({ shared: [{ id: 'a', rp: 'ipp/print', relayPort: 9, address: 'not-an-ip' }] }).shared[0].address).toBeNull();
  });
  it('drops invalid printers from the config and strips control chars', () => {
    const c = P.validateConfig({ printers: [{ queue: 'Office_Laser', name: 'Office\u0007 Laser' }, { queue: '../x' }], scanner: { port: 0 }, heartbeatSec: 1 });
    expect(c.printers).toEqual([{ queue: 'Office_Laser', name: 'Office Laser', model: '', color: true, duplex: false }]);
    expect(c.scanner).toBeNull();
    expect(c.heartbeatSec).toBe(30);
  });
});

describe('mDNS rendering (avahi service files)', () => {
  const printer = { queue: 'Office_Laser', name: 'Office <Laser> & Co', model: 'Samsung SCX-3400', color: false, duplex: true };
  it('renders an AirPrint _ipp._tcp record pointing at the relay port', () => {
    const x = M.renderIppService(printer, { port: 631, site: 'Main', printAuth: true });
    expect(x).toContain('<type>_ipp._tcp</type>');
    expect(x).toContain('<subtype>_universal._sub._ipp._tcp</subtype>');
    expect(x).toContain('<port>631</port>');
    expect(x).toContain('<txt-record>rp=printers/Office_Laser</txt-record>');
    expect(x).toContain('image/urf');
    expect(x).toMatch(/<txt-record>URF=[^<]*W8[^<]*<\/txt-record>/);
    expect(x).toContain('<txt-record>Color=F</txt-record>');
    expect(x).toContain('<txt-record>Duplex=T</txt-record>');
    expect(x).toContain('<txt-record>air=username,password</txt-record>');
    expect(x).toContain('<txt-record>ps=relay</txt-record>');
    expect(x).toContain('<name>Office &lt;Laser&gt; &amp; Co @ Main</name>');
    expect(x).not.toContain('_ipps._tcp');
  });
  it('adds _ipps._tcp with TLS only when the main site serves IPPS', () => {
    const x = M.renderIppService(printer, { port: 631, site: 'Main', ipps: true });
    expect(x).toContain('<type>_ipps._tcp</type>');
    expect(x).toContain('<txt-record>TLS=1.2</txt-record>');
    expect(x).toContain('<txt-record>air=none</txt-record>');
  });
  it('renders the eSCL _uscan._tcp record', () => {
    const x = M.renderUscanService({ name: 'Flatbed', model: 'SCX-3400' }, { port: 8090, site: 'Main' });
    expect(x).toContain('<type>_uscan._tcp</type>');
    expect(x).toContain('<port>8090</port>');
    expect(x).toContain('<txt-record>rs=eSCL</txt-record>');
    expect(x).toMatch(/<txt-record>uuid=[0-9a-f-]{36}<\/txt-record>/);
  });
  it('keeps UUIDs stable and instance names within 63 bytes', () => {
    expect(M.stableUuid('a')).toBe(M.stableUuid('a'));
    expect(M.stableUuid('a')).not.toBe(M.stableUuid('b'));
    expect(Buffer.byteLength(M.instanceName('é'.repeat(80)))).toBeLessThanOrEqual(63);
  });
  it('rejects control characters', () => {
    expect(() => M.xmlEscape('a\u0001b')).toThrow();
  });
  it('syncs only its own files in the avahi directory', () => {
    const dir = tmp();
    fs.writeFileSync(path.join(dir, 'ssh.service'), 'foreign');
    fs.writeFileSync(path.join(dir, 'printershare-ipp-Old.service'), 'stale');
    const files = M.renderAll(P.validateConfig({ printers: [{ queue: 'Office_Laser' }], scanner: { name: 'S', port: 8090 } }), { ippPort: 631, esclPort: 8090, site: 'Main' });
    const r1 = M.syncServiceDir(dir, files);
    expect(r1.removed).toEqual(['printershare-ipp-Old.service']);
    expect(r1.written.sort()).toEqual(['printershare-ipp-Office_Laser.service', 'printershare-uscan.service']);
    expect(fs.readFileSync(path.join(dir, 'ssh.service'), 'utf8')).toBe('foreign');
    expect(M.syncServiceDir(dir, files).written).toEqual([]);
  });
});

describe('LAN discovery parsers', () => {
  const avahi = [
    '+;eth0;IPv4;HP\\032ENVY\\0326000;_ipp._tcp;local',
    '=;eth0;IPv4;HP\\032ENVY\\0326000;_ipp._tcp;local;NPI1.local;192.168.1.50;631;"txtvers=1" "rp=ipp/print" "ty=HP ENVY 6000"',
    '=;eth0;IPv6;HP\\032ENVY\\0326000;_ipp._tcp;local;NPI1.local;fe80::1;631;"rp=ipp/print"',
    '=;eth0;IPv4;Office\\032Laser\\032\\064\\032Main;_ipp._tcp;local;sat.local;192.168.1.5;631;"ps=relay" "rp=printers/Office_Laser"',
  ].join('\n');
  it('parses avahi-browse parsable output with escapes and TXT', () => {
    const e = D.parseAvahiBrowse(avahi);
    expect(e).toHaveLength(3);
    expect(e[0]).toMatchObject({ name: 'HP ENVY 6000', address: '192.168.1.50', port: 631, txt: { rp: 'ipp/print', ty: 'HP ENVY 6000' } });
  });
  it('ignores our own relay announcements and prefers IPv4', () => {
    const lp = D.localPrinters(D.parseAvahiBrowse(avahi));
    expect(lp.map((p: { name: string; address: string }) => [p.name, p.address])).toEqual([['HP ENVY 6000', '192.168.1.50']]);
  });
  it('parses /proc/net/arp, skipping incomplete entries', () => {
    const arp = D.parseArp([
      'IP address       HW type     Flags       HW address            Mask     Device',
      '192.168.1.77     0x1         0x2         AA:BB:CC:DD:EE:01     *        eth0',
      '192.168.1.78     0x1         0x0         00:00:00:00:00:00     *        eth0',
    ].join('\n'));
    expect([...arp]).toEqual([['aa:bb:cc:dd:ee:01', '192.168.1.77']]);
  });
  it('resolves shared printers by MAC first, then mDNS name, then host', () => {
    const seen = { arp: new Map([['aa:bb:cc:dd:ee:01', '192.168.1.77']]), printers: D.parseAvahiBrowse(avahi) };
    expect(D.resolvePrinter({ mac: 'aa:bb:cc:dd:ee:01', mdns: 'HP ENVY 6000', port: 631 }, seen)).toEqual({ host: '192.168.1.77', port: 631, via: 'mac' });
    expect(D.resolvePrinter({ mac: 'aa:bb:cc:dd:ee:02', mdns: 'hp envy 6000', port: 631 }, seen)).toEqual({ host: '192.168.1.50', port: 631, via: 'mdns' });
    expect(D.resolvePrinter({ host: 'printer.lan', port: 631 }, seen)).toEqual({ host: 'printer.lan', port: 631, via: 'host' });
    expect(D.resolvePrinter({ mac: 'aa:bb:cc:dd:ee:02', port: 631 }, seen)).toBeNull();
  });
});

describe('satellite config', () => {
  const base = { PRINTERSHARE_ROLE: 'satellite', SATELLITE_MAIN_HOST: 'printershare.example-tailnet.ts.net', SATELLITE_STATE_DIR: '/tmp/x' };
  it('parses shared printers', () => {
    const s = C.parseSharedPrinters('id=Study_Laser,mac=AA-BB-CC-DD-EE-01,relay=8631 | id=Den,mdns=HP ENVY 6000,rp=/ipp/print,relay=8632,name=Den printer');
    expect(s).toEqual([
      { id: 'Study_Laser', name: 'Study_Laser', mac: 'aa:bb:cc:dd:ee:01', mdns: null, host: null, port: 631, rp: 'ipp/print', relay: 8631 },
      { id: 'Den', name: 'Den printer', mac: null, mdns: 'HP ENVY 6000', host: null, port: 631, rp: 'ipp/print', relay: 8632 },
    ]);
  });
  it('rejects bad shared printer entries', () => {
    expect(() => C.parseSharedPrinters('id=x,relay=8631')).toThrow(/mac=, mdns= or host=/);
    expect(() => C.parseSharedPrinters('id=x,host=a;b,relay=1')).toThrow(/host/);
    expect(() => C.parseSharedPrinters('id=x,host=a,relay=99999')).toThrow(/relay/);
    expect(() => C.parseSharedPrinters('id=x,host=a,relay=1,rp=../x')).toThrow(/rp/);
  });
  it('requires the role and main host and rejects duplicate ports', () => {
    expect(C.loadConfig(base)).toMatchObject({ mainHost: 'printershare.example-tailnet.ts.net', ippPort: 631, esclPort: 8090, statusPort: 8088 });
    expect(() => C.loadConfig({ ...base, PRINTERSHARE_ROLE: '' })).toThrow(/PRINTERSHARE_ROLE/);
    expect(() => C.loadConfig({ ...base, SATELLITE_MAIN_HOST: 'http://x' })).toThrow(/SATELLITE_MAIN_HOST/);
    expect(() => C.loadConfig({ ...base, SATELLITE_ESCL_PORT: '8088' })).toThrow(/used twice/);
    expect(() => C.loadConfig({ ...base, SATELLITE_PAIRING_TOKEN: 'short' })).toThrow(/PAIRING_TOKEN/);
  });
});

/** Start a TCP server that answers "<tag>:<data>" and counts connections. */
function echoServer(tag: string): Promise<{ port: number; count: () => number; close: () => Promise<void> }> {
  let n = 0;
  const srv = net.createServer((s) => { n++; s.on('data', d => s.write(`${tag}:${d}`)); });
  return new Promise(r => srv.listen(0, '127.0.0.1', () => r({
    port: (srv.address() as net.AddressInfo).port,
    count: () => n,
    close: () => new Promise<void>(c => srv.close(() => c())),
  })));
}

/** Connect, send "ping", resolve with the reply ('' if closed without data). */
function talk(port: number): Promise<string> {
  return new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port });
    let out = '';
    s.on('connect', () => s.write('ping'));
    s.on('data', (d) => { out += d; s.end(); });
    s.on('close', () => resolve(out));
    s.on('error', () => resolve(out));
  });
}

describe('fixed-target relay', () => {
  it('pipes allowed clients to the resolved target', async () => {
    const up = await echoServer('A');
    const relay = createRelay({ name: 't', port: 0, bind: '127.0.0.1', allow: () => true,
      resolveTarget: () => ({ host: '127.0.0.1', port: up.port }), validateTarget: () => true });
    await relay.start();
    expect(await talk(relay.stats().port)).toBe('A:ping');
    await relay.stop(); await up.close();
  });
  it('drops clients outside the source allow-list without touching the target', async () => {
    const up = await echoServer('A');
    const relay = createRelay({ name: 't', port: 0, bind: '127.0.0.1', allow: () => false,
      resolveTarget: () => ({ host: '127.0.0.1', port: up.port }), validateTarget: () => true });
    await relay.start();
    expect(await talk(relay.stats().port)).toBe('');
    expect(up.count()).toBe(0);
    expect(relay.stats().rejected).toBe(1);
    await relay.stop(); await up.close();
  });
  it('never connects to a target rejected by the target policy', async () => {
    const up = await echoServer('A');
    const relay = createRelay({ name: 't', port: 0, bind: '127.0.0.1', allow: () => true,
      resolveTarget: () => ({ host: '127.0.0.1', port: up.port }), validateTarget: () => false });
    await relay.start();
    expect(await talk(relay.stats().port)).toBe('');
    expect(up.count()).toBe(0);
    expect(relay.stats().lastError).toMatch(/rejected by policy/);
    await relay.stop(); await up.close();
  });
  it('re-points after a failed connect (printer got a new address)', async () => {
    const dead = await echoServer('X');
    const deadPort = dead.port;
    await dead.close();
    const live = await echoServer('B');
    let target = { host: '127.0.0.1', port: deadPort };
    let rediscovered = 0;
    const relay = createRelay({ name: 't', port: 0, bind: '127.0.0.1', allow: () => true,
      resolveTarget: () => target, validateTarget: () => true,
      onTargetError: () => { rediscovered++; target = { host: '127.0.0.1', port: live.port }; } });
    await relay.start();
    expect(await talk(relay.stats().port)).toBe('B:ping');
    expect(rediscovered).toBe(1);
    await relay.stop(); await live.close();
  });
});

describe('satellite store: pairing tokens and credentials', () => {
  it('tokens are single-use, expire, and are hashed at rest', () => {
    let t = 1_000_000;
    const store = createStore({ file: path.join(tmp(), 'satellites.json'), now: () => t });
    const { token } = store.createPairingToken({ label: 'Second house' });
    const raw = fs.readFileSync(store.file, 'utf8');
    expect(raw).not.toContain(token);
    expect((fs.statSync(store.file).mode & 0o777).toString(8)).toBe('600');
    expect(store.consumePairingToken(token)).toEqual({ label: 'Second house' });
    expect(store.consumePairingToken(token)).toBeNull();
    const { token: t2 } = store.createPairingToken({});
    t += 16 * 60 * 1000;
    expect(store.consumePairingToken(t2)).toBeNull();
    expect(store.pendingTokens()).toEqual([]);
    expect(store.consumePairingToken('not a token')).toBeNull();
  });
  it('keeps at most 10 pending tokens', () => {
    const store = createStore({ file: path.join(tmp(), 's.json') });
    const first = store.createPairingToken({}).token;
    for (let i = 0; i < 10; i++) store.createPairingToken({});
    expect(store.pendingTokens()).toHaveLength(10);
    expect(store.consumePairingToken(first)).toBeNull();
  });
  it('authenticates satellites only with the right secret', () => {
    const store = createStore({ file: path.join(tmp(), 's.json') });
    const { id, secret } = store.registerSatellite({ name: 'pi', address: TS6 });
    expect(fs.readFileSync(store.file, 'utf8')).not.toContain(secret);
    expect(store.authenticate(id, secret)).toMatchObject({ id, name: 'pi' });
    expect(store.authenticate(id, fakeToken())).toBeNull();
    expect(store.authenticate('sat_0000000000000000', secret)).toBeNull();
    expect(store.remove(id)).toBe(true);
    expect(store.authenticate(id, secret)).toBeNull();
  });
});

describe('rate limiter', () => {
  it('limits per key per window', () => {
    let t = 0;
    const lim = makeRateLimiter(2, 1000, () => t);
    expect([lim('a'), lim('a'), lim('a'), lim('b')]).toEqual([false, false, true, false]);
    t = 1000;
    expect(lim('a')).toBe(false);
  });
});

describe('main-site satellite routes', () => {
  function setup(env: Record<string, string> = {}) {
    const store = createStore({ file: path.join(tmp(), 's.json') });
    const calls: string[][] = [];
    const routers = createSatelliteRouters({
      store,
      env: { GUEST_PRINTING: 'false', ...env },
      listQueues: () => [
        { name: 'Office_Laser', info: 'Office Laser', makeModel: 'Samsung SCX-3400 Series', shared: true },
        { name: 'Private_Q', info: 'Private', makeModel: '', shared: false },
      ],
      listScanners: async () => [{ vendor: 'Samsung', model: 'SCX-3400' }],
      lpadmin: (args: string[]) => { calls.push(args); },
      mainHost: () => ({ hostname: 'printershare.example-tailnet.ts.net' }),
    });
    const app = express();
    app.use(express.json());
    app.use('/api/v1/satellites', routers.admin);
    app.use('/api/v1/satellite', routers.agent);
    return { app, store, calls };
  }

  it('pairs with a one-time token, then heartbeats with the issued secret', async () => {
    const { app, store } = setup({ PRINTERSHARE_ESCL_PORT: '8090' });
    const created = await request(app).post('/api/v1/satellites/pairing-tokens').send({ label: 'Second house' });
    expect(created.status).toBe(201);
    expect(created.body.env).toContain('SATELLITE_MAIN_HOST=printershare.example-tailnet.ts.net');
    const pair = await request(app).post('/api/v1/satellite/pair').send({ token: created.body.token, name: 'pi-zero', version: '1.3.0' });
    expect(pair.status).toBe(200);
    expect(pair.body.id).toMatch(/^sat_/);
    const again = await request(app).post('/api/v1/satellite/pair').send({ token: created.body.token, name: 'pi-zero' });
    expect(again.status).toBe(401);

    const hb = await request(app).post('/api/v1/satellite/heartbeat')
      .set('Authorization', `Bearer ${pair.body.id}.${pair.body.secret}`)
      .send({ version: '1.3.0', shared: [{ id: 'Study_Laser', name: 'Study', rp: 'ipp/print', relayPort: 8631, address: '192.168.1.77', online: true }] });
    expect(hb.status).toBe(200);
    expect(hb.body.config.printers.map((p: { queue: string }) => p.queue)).toEqual(['Office_Laser']);
    expect(hb.body.config.scanner).toMatchObject({ port: 8090 });
    expect(hb.body.config.printAuth).toBe(true);
    const sat = store.list()[0];
    expect(sat).toMatchObject({ name: 'pi-zero', label: 'Second house', online: true, address: '127.0.0.1' });
    expect(sat.report.shared[0].id).toBe('Study_Laser');
  });

  it('rejects bad credentials and bad bodies', async () => {
    const { app, store } = setup();
    const { id, secret } = store.registerSatellite({ name: 'pi', address: '127.0.0.1' });
    expect((await request(app).post('/api/v1/satellite/heartbeat').send({})).status).toBe(401);
    expect((await request(app).post('/api/v1/satellite/heartbeat').set('Authorization', `Bearer ${id}.${fakeToken()}`).send({})).status).toBe(401);
    expect((await request(app).post('/api/v1/satellite/heartbeat').set('Authorization', `Bearer ${id}.${secret}`)
      .send({ shared: [{ id: 'x', rp: '../../etc', relayPort: 1 }] })).status).toBe(400);
    expect((await request(app).post('/api/v1/satellite/pair').send({ token: 'short', name: 'x' })).status).toBe(400);
    expect((await request(app).post('/api/v1/satellite/pair').send({ token: fakeToken(), name: 'x' })).status).toBe(401);
  });

  it('refuses sources outside SATELLITE_ALLOWED_NETWORKS', async () => {
    const { app } = setup({ SATELLITE_ALLOWED_NETWORKS: `${cgnat(64, 0, 0)}/10` });
    const r = await request(app).post('/api/v1/satellite/pair').send({ token: fakeToken(), name: 'x' });
    expect(r.status).toBe(403);
  });

  it('rate-limits pairing attempts', async () => {
    const { app } = setup();
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) codes.push((await request(app).post('/api/v1/satellite/pair').send({ token: fakeToken(), name: 'x' })).status);
    expect(codes.slice(0, 10).every(c => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });

  it('adds a shared-back printer as a CUPS queue via lpadmin argv', async () => {
    const { app, store, calls } = setup();
    const { id } = store.registerSatellite({ name: 'pi', address: TS6 });
    store.recordHeartbeat(id, P.validateHeartbeat({ shared: [{ id: 'Study_Laser', name: 'Study', rp: 'ipp/print', relayPort: 8631 }] }), TS6);
    const r = await request(app).post(`/api/v1/satellites/${id}/printers/Study_Laser/queue`).send({});
    expect(r.status).toBe(201);
    expect(r.body.uri).toBe(`ipp://[${TS6}]:8631/ipp/print`);
    expect(calls[0]).toEqual(['-p', 'Study_Laser', '-E', '-v', `ipp://[${TS6}]:8631/ipp/print`, '-m', 'everywhere', '-D', 'Study (pi)', '-L', 'pi']);
    expect(store.get(id).queues).toEqual({ Study_Laser: 'Study_Laser' });
    expect((await request(app).post(`/api/v1/satellites/${id}/printers/Study_Laser/queue`).send({ queue: 'bad name;x' })).status).toBe(400);
    expect((await request(app).post(`/api/v1/satellites/${id}/printers/Nope/queue`).send({})).status).toBe(404);
    expect((await request(app).delete(`/api/v1/satellites/${id}`)).status).toBe(200);
    expect((await request(app).get('/api/v1/satellites')).body.satellites).toEqual([]);
  });
});

describe('satellite runtime', () => {
  it('pairs, heartbeats, writes avahi files and keeps secrets off the status page', async () => {
    const stateDir = tmp();
    const avahiDir = tmp();
    const token = fakeToken();
    const secret = fakeToken();
    const cfg = C.loadConfig({
      PRINTERSHARE_ROLE: 'satellite', SATELLITE_MAIN_HOST: 'printershare.example-tailnet.ts.net',
      SATELLITE_PAIRING_TOKEN: token, SATELLITE_STATE_DIR: stateDir, SATELLITE_AVAHI_DIR: avahiDir,
      SATELLITE_SITE_LABEL: 'Main', SATELLITE_SHARED_PRINTERS: 'id=Study_Laser,mac=aa:bb:cc:dd:ee:01,relay=8631',
    });
    const sent: Array<{ path: string; body: Record<string, unknown>; bearer: string | null }> = [];
    const sat = new Satellite(cfg, {
      callMain: async (_c: unknown, _m: string, p: string, body: Record<string, unknown>, bearer: string | null) => {
        sent.push({ path: p, body, bearer });
        if (p.endsWith('/pair')) return { status: 200, body: { id: 'sat_0123456789abcdef', secret, heartbeatSec: 30 } };
        return { status: 200, body: { config: { printers: [{ queue: 'Office_Laser', name: 'Office Laser' }], scanner: { name: 'Flatbed', port: 8090 }, heartbeatSec: 30 } } };
      },
      browse: async () => [],
      readArp: () => new Map([['aa:bb:cc:dd:ee:01', '192.168.1.77']]),
      knock: async () => {},
    });
    await sat.discover();
    await sat.heartbeat();
    expect(sent.map(s => s.path)).toEqual(['/api/v1/satellite/pair', '/api/v1/satellite/heartbeat']);
    expect(sent[0].body.token).toBe(token);
    expect(sent[1].bearer).toBe(`sat_0123456789abcdef.${secret}`);
    expect((sent[1].body.shared as Array<{ address: string }>)[0].address).toBe('192.168.1.77');
    expect((fs.statSync(path.join(stateDir, 'state.json')).mode & 0o777).toString(8)).toBe('600');
    expect(fs.readdirSync(avahiDir).sort()).toEqual(['printershare-ipp-Office_Laser.service', 'printershare-uscan.service']);
    const snap = JSON.stringify(sat.snapshot());
    expect(snap).not.toContain(secret);
    expect(snap).not.toContain(token);
    expect(renderStatusHtml(sat.snapshot())).toContain('Office Laser @ Main');
    await sat.stop();
  });

  it('derives queue-safe ids from mDNS names', () => {
    expect(idFromName('HP ENVY 6000 [A1B2]')).toBe('HP_ENVY_6000_A1B2_');
    expect(P.isValidId(idFromName('***'))).toBe(true);
  });
});
