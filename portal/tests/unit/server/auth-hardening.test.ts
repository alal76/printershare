// Beta test version v1.3.0
/**
 * Regression tests for auth hardening: login rate-limit keying (trusted
 * proxies only), server-side forced password change, and the session
 * cookie lifetime (PORTAL_SESSION_TTL).
 */
import { createRequire } from 'node:module';
import { describe, it, expect, beforeAll } from 'vitest';

const req = createRequire(import.meta.url);
const request = req('supertest');
const express = req('express');

let app: unknown;
let auth: Record<string, any>;

beforeAll(() => {
  process.env.PORTAL_SESSION_TTL = '600';
  process.env.PORTAL_SECRET = 'test-secret-0123456789abcdef0123456789';
  process.env.CUPS_LOCAL = '1';
  delete process.env.TRUST_PROXY;
  app = req('../../../server/app');
  auth = req('../../../server/lib/auth');
  auth.setRuntimeAuth(true);
});

async function failLogin(target: unknown, xff: string) {
  return request(target).post('/api/v1/auth/login').set('X-Forwarded-For', xff).send({ username: 'admin', password: 'wrong' });
}

describe('login rate limit keys on the real client IP', () => {
  it('rotating spoofed X-Forwarded-For entries in front of nginx\'s does not reset the limit', async () => {
    // Peer is loopback (= trusted nginx); nginx appends the real client last.
    for (let i = 0; i < 10; i++) {
      expect((await failLogin(app, `10.0.${i}.1, 203.0.113.9`)).status).toBe(401);
    }
    expect((await failLogin(app, '10.9.9.9, 203.0.113.9')).status).toBe(429);
    // A different real client is unaffected.
    expect((await failLogin(app, '203.0.113.10')).status).toBe(401);
  });

  it('X-Forwarded-For from an untrusted peer is ignored entirely', async () => {
    const { trustProxyList } = req('../../../server/lib/network-topology');
    const direct = express();
    direct.use(express.json());
    direct.set('trust proxy', trustProxyList({ TRUST_PROXY: '192.0.2.53' })); // loopback not trusted
    direct.use('/api/v1/auth', req('../../../server/routes/auth'));
    for (let i = 0; i < 10; i++) {
      expect((await failLogin(direct, `198.51.100.${i}`)).status).toBe(401);
    }
    expect((await failLogin(direct, '198.51.100.200')).status).toBe(429);
  });
});

describe('forced password change is enforced server-side', () => {
  it('blocks other APIs with 403 until the default password is changed', async () => {
    auth.setRuntimePassword('changeme'); // factory default
    expect(auth.isDefaultPassword()).toBe(true);
    const cookie = `ps_session=${auth.createSessionToken('admin')}`;
    const blocked = await request(app).get('/api/v1/settings').set('Cookie', cookie);
    expect(blocked.status).toBe(403);
    expect(blocked.body.reason).toBe('password_change_required');
    const me = await request(app).get('/api/v1/auth/me').set('Cookie', cookie);
    expect(me.body).toMatchObject({ authenticated: true, mustChangePassword: true });
    // Logout stays reachable.
    expect((await request(app).post('/api/v1/auth/logout').set('Cookie', cookie)).status).toBe(200);

    auth.setRuntimePassword('Correct-Horse-9');
    const ok = await request(app).get('/api/v1/auth/me').set('Cookie', cookie);
    expect(ok.body.mustChangePassword).toBe(false);
    expect((await request(app).get('/api/v1/settings').set('Cookie', cookie)).status).not.toBe(403);
  });
});

describe('session lifetime', () => {
  it('cookie Max-Age and token exp follow PORTAL_SESSION_TTL', async () => {
    const res = await request(app).post('/api/v1/auth/login').set('X-Forwarded-For', '203.0.113.50').send({ username: 'admin', password: 'Correct-Horse-9' });
    expect(res.status).toBe(200);
    expect(String(res.headers['set-cookie'])).toContain('Max-Age=600');
    const token = decodeURIComponent(/ps_session=([^;]+)/.exec(String(res.headers['set-cookie']))![1]);
    const payload = JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString());
    expect(payload.exp - Math.floor(Date.now() / 1000)).toBeGreaterThan(590);
    expect(payload.exp - Math.floor(Date.now() / 1000)).toBeLessThanOrEqual(600);
  });

  it.each([
    ['', 28800], ['abc', 28800], ['-5', 28800], ['1.5', 28800],
    ['10', 300], ['3600', 3600], ['99999999', 30 * 24 * 3600],
  ])('parseSessionTtl(%j) = %d', (raw, want) => {
    expect(auth.parseSessionTtl(raw)).toBe(want);
  });
});
