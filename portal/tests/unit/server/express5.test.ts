/**
 * Express 5 behaviour of the real app: the SPA fallback route syntax
 * ('/{*splat}'), JSON (not HTML) errors from the final error handler,
 * body-parser errors keeping their 4xx status, and handlers that must cope
 * with req.body being undefined when no body was sent.
 */
import { createRequire } from 'node:module';
import { describe, it, expect, beforeAll } from 'vitest';

const req = createRequire(import.meta.url);
let app: unknown;
let request: (app: unknown) => Record<string, (...a: unknown[]) => Record<string, (...a: unknown[]) => unknown>>;

beforeAll(() => {
  process.env.PORTAL_AUTH = 'false';
  request = req('supertest');
  app = req('../../../server/app');
});

describe('Express 5 migration', () => {
  it('unknown API paths get a JSON 404, not the SPA', async () => {
    const r = await request(app).get('/api/v1/does-not-exist');
    expect(r.status).toBe(404);
    expect(r.body).toEqual({ error: 'Not found' });
  });

  it('non-API paths reach the SPA fallback (index.html or a JSON 404 when the SPA is not built)', async () => {
    for (const p of ['/', '/scan', '/sites/deep/link']) {
      const r = await request(app).get(p);
      expect([200, 404], p).toContain(r.status);
      if (r.status === 404) expect(r.body.error).toBeTruthy();
    }
  });

  it('malformed JSON is a JSON 400, without a stack trace', async () => {
    const r = await request(app).post('/api/v1/auth/login').set('Content-Type', 'application/json').send('{"username":');
    expect(r.status).toBe(400);
    expect(r.headers['content-type']).toMatch(/application\/json/);
    expect(JSON.stringify(r.body)).not.toMatch(/at .*\.js:\d+/);
  });

  it('handlers cope with a missing body (req.body is undefined in Express 5)', async () => {
    const r = await request(app).post('/api/v1/wizard/state');
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/step must be a number/);
  });
});
