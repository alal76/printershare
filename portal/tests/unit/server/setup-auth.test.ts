// Beta test version v1.3.0
/**
 * Auth behaviour of the drivers & setup endpoints through the real app:
 * protected by default, opened (GET only, /api/v1/setup only) by
 * PORTAL_PUBLIC_SETUP=true.
 */
import { createRequire } from 'node:module';
import { describe, it, expect, beforeAll, afterEach } from 'vitest';

const req = createRequire(import.meta.url);
let app: unknown;
let request: (app: unknown) => { get: (u: string) => { set: (k: string, v: string) => Promise<{ status: number; body: Record<string, unknown> }> }; post: (u: string) => Promise<{ status: number }> };

beforeAll(() => {
  // Must be set before lib/auth is first required.
  process.env.PORTAL_AUTH = 'true';
  process.env.PORTAL_SECRET = 'test-secret-0123456789abcdef0123456789';
  process.env.CUPS_LOCAL = '1';
  request = req('supertest');
  app = req('../../../server/app');
});

afterEach(() => {
  delete process.env.PORTAL_PUBLIC_SETUP;
});

describe('drivers & setup auth', () => {
  it('requires a session by default', async () => {
    const res = await request(app).get('/api/v1/setup').set('Host', 'printershare.local');
    expect(res.status).toBe(401);
    const script = await request(app).get('/api/v1/setup/printers/Q/install.sh').set('Host', 'printershare.local');
    expect(script.status).toBe(401);
  });

  it('PORTAL_PUBLIC_SETUP=true opens only the setup GET endpoints', async () => {
    process.env.PORTAL_PUBLIC_SETUP = 'true';
    const res = await request(app).get('/api/v1/setup').set('Host', 'printershare.local');
    expect(res.status).toBe(200);
    expect(res.body.publicSetup).toBe(true);
    // Unknown queue (no CUPS in tests) → 404, i.e. auth let it through.
    const script = await request(app).get('/api/v1/setup/printers/Q/install.sh').set('Host', 'printershare.local');
    expect(script.status).toBe(404);
    // Everything else stays protected.
    expect((await request(app).get('/api/v1/settings').set('Host', 'h')).status).toBe(401);
    expect((await request(app).get('/api/v1/devices').set('Host', 'h')).status).toBe(401);
    expect((await request(app).get('/api/v1/setupx').set('Host', 'h')).status).toBe(401);
    expect((await request(app).post('/api/v1/setup')).status).toBe(401);
  });

  it('auth config advertises the public setup flag', async () => {
    process.env.PORTAL_PUBLIC_SETUP = 'true';
    const res = await request(app).get('/api/v1/auth/config').set('Host', 'h');
    expect(res.body.publicSetup).toBe(true);
  });
});
