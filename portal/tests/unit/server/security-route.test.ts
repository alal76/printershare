// Beta test version v1.3.0
/**
 * Route tests for /api/v1/security (validation, password enforcement) and
 * the nginx auth_request endpoint /api/v1/auth/verify.
 */
import { createRequire } from 'node:module';
import { describe, it, expect, beforeAll } from 'vitest';

const req = createRequire(import.meta.url);
const request = req('supertest');
const express = req('express');
const { createSecurityRouter } = req('../../../server/routes/security');

const applied: unknown[] = [];

function makeApp() {
  const app = express();
  app.use(express.json());
  app.use('/api/v1/security', createSecurityRouter({
    detect: () => ['192.168.1.0/24'],
    env:    () => ({}),
    apply:  (s: unknown, secrets: unknown) => { applied.push({ s, secrets }); return { ok: true, steps: [], generated: {} }; },
  }));
  return app;
}

describe('/api/v1/security', () => {
  it('GET reports default-deny posture and detected networks', async () => {
    const res = await request(makeApp()).get('/api/v1/security');
    expect(res.status).toBe(200);
    expect(res.body.settings).toMatchObject({ guestPrinting: false, sambaGuest: false, nfsEnabled: false });
    expect(res.body.suggestedNetworks).toEqual(['192.168.1.0/24']);
    expect(res.body.passwordNeedsChange).toBe(true); // factory default in tests
  });

  it('preview validates and renders without applying', async () => {
    const bad = await request(makeApp()).post('/api/v1/security/preview').send({ settings: { allowedNetworks: ['0.0.0.0/0'] } });
    expect(bad.status).toBe(400);
    const ok = await request(makeApp()).post('/api/v1/security/preview').send({ settings: { allowedNetworks: ['192.168.1.0/24'] } });
    expect(ok.status).toBe(200);
    expect(ok.body.files.cupsd).toContain('Allow 192.168.1.0/24');
    expect(ok.body.files.exportsBlock).toBe('(nothing exported)');
    expect(applied).toHaveLength(0);
  });

  it('apply refuses while the default password is active, or a weak new one', async () => {
    const app = makeApp();
    const settings = { allowedNetworks: ['192.168.1.0/24'] };
    expect((await request(app).post('/api/v1/security/apply').send({ settings })).status).toBe(400);
    expect((await request(app).post('/api/v1/security/apply').send({ settings, adminPassword: 'changeme' })).status).toBe(400);
    const ok = await request(app).post('/api/v1/security/apply').send({ settings, adminPassword: 'Correct-Horse-9', sambaPassword: 'Samba-Pass-123' });
    expect(ok.status).toBe(200);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ secrets: { adminPassword: 'Correct-Horse-9', sambaPassword: 'Samba-Pass-123' } });
    // Auth is switched on by the apply: the caller keeps a session.
    expect(String(ok.headers['set-cookie'])).toMatch(/ps_session=.+HttpOnly/);
  });
});

describe('/api/v1/auth/verify (nginx auth_request)', () => {
  let app: unknown;
  beforeAll(() => {
    process.env.PORTAL_AUTH = 'true';
    process.env.PORTAL_SECRET = 'test-secret-0123456789abcdef0123456789';
    process.env.CUPS_LOCAL = '1';
    app = req('../../../server/app');
    req('../../../server/lib/auth').setRuntimeAuth(true); // module may be cached with auth off
  });

  it('401 without a session, 204 when guest scanning is enabled', async () => {
    delete process.env.GUEST_SCANNING;
    expect((await request(app).get('/api/v1/auth/verify?scope=scan')).status).toBe(401);
    process.env.GUEST_SCANNING = 'true';
    expect((await request(app).get('/api/v1/auth/verify?scope=scan')).status).toBe(204);
    // Guest scanning does not open other scopes.
    expect((await request(app).get('/api/v1/auth/verify')).status).toBe(401);
    delete process.env.GUEST_SCANNING;
  });

  it('204 with a valid session', async () => {
    const auth = req('../../../server/lib/auth');
    const token = auth.createSessionToken('admin');
    const res = await request(app).get('/api/v1/auth/verify?scope=scan').set('Cookie', `ps_session=${token}`);
    expect(res.status).toBe(204);
  });

  it('/auth/config and /auth/me see a runtime auth toggle without a restart', async () => {
    expect((await request(app).get('/api/v1/auth/config')).body.authEnabled).toBe(true);
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(401);
  });

  it('the security API itself requires a session', async () => {
    expect((await request(app).get('/api/v1/security')).status).toBe(401);
  });
});
