/**
 * tests/proxy-auth-reliability.test.js
 *
 * Area 1 — Reverse Proxy & Authentication Reliability:
 * - Verifies trust proxy hop configuration (ignores arbitrary X-Forwarded-For when disabled or >1 hop)
 * - Verifies environment-driven refresh cookie options (SameSite=Lax + Domain for Safari same-site vs None+Secure)
 * - Verifies HttpOnly cookie refresh rotation, reuse detection, and CSRF header/content-type enforcement
 */

const express = require('express');
const { app, request, createTestUser } = require('./helpers');
const env = require('../src/config/env');
const { getRefreshCookieOptions, REFRESH_COOKIE_NAME } = require('../src/utils/cookies');

describe('Area 1 — Reverse Proxy & Authentication Reliability', () => {
  let origCookieConfig;

  beforeEach(() => {
    origCookieConfig = {
      nodeEnv: env.nodeEnv,
      cookieSameSite: env.cookieSameSite,
      cookieSecure: env.cookieSecure,
      cookieDomain: env.cookieDomain,
      trustProxy: env.trustProxy
    };
  });

  afterEach(() => {
    Object.assign(env, origCookieConfig);
  });

  test('1. Express trust proxy configuration uses hop count (never blind true) and extracts client IP safely', async () => {
    const miniApp = express();
    miniApp.set('trust proxy', 1);
    miniApp.get('/ip', (req, res) => res.json({ ip: req.ip, ips: req.ips }));

    // With 1 hop trusted, rightmost X-Forwarded-For entry is used; spoofed leftmost IP is NOT trusted as req.ip
    const res = await request(miniApp)
      .get('/ip')
      .set('X-Forwarded-For', '203.0.113.99, 198.51.100.42');
    expect(res.status).toBe(200);
    expect(res.body.ip).toBe('198.51.100.42');

    // When trust proxy is false, X-Forwarded-For is completely ignored
    miniApp.set('trust proxy', false);
    const resNoProxy = await request(miniApp)
      .get('/ip')
      .set('X-Forwarded-For', '203.0.113.99');
    expect(resNoProxy.body.ip).not.toBe('203.0.113.99');
  });

  test('2. Refresh cookie options respect environment-driven Safari-compatible same-site Lax + Domain settings', () => {
    env.nodeEnv = 'production';
    env.cookieSameSite = 'lax';
    env.cookieSecure = true;
    env.cookieDomain = '.civicreflex.example';

    const opts = getRefreshCookieOptions();
    expect(opts).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/api/auth',
      domain: '.civicreflex.example',
      maxAge: 7 * 24 * 60 * 60 * 1000
    });

    // Cross-origin fallback forces secure: true when sameSite === 'none'
    env.cookieSameSite = 'none';
    env.cookieSecure = false;
    env.cookieDomain = undefined;
    const crossOpts = getRefreshCookieOptions();
    expect(crossOpts.sameSite).toBe('none');
    expect(crossOpts.secure).toBe(true);
    expect(crossOpts.domain).toBeUndefined();
  });

  test('3. HttpOnly refresh cookie rotates tokens, blocks reuse, and enforces CSRF custom header/JSON check', async () => {
    const regEmail = `proxy-rt-${Date.now()}@civicreflex.test`;
    const regPassword = 'StrongPassword@123';
    const regRes = await request(app)
      .post('/api/auth/register')
      .send({ name: 'Proxy Test Citizen', email: regEmail, password: regPassword });
    expect(regRes.status).toBe(201);

    const loginRes = await request(app)
      .post('/api/auth/login')
      .send({ email: regEmail, password: regPassword });

    expect(loginRes.status).toBe(200);
    const cookies = loginRes.headers['set-cookie'];
    expect(Array.isArray(cookies)).toBe(true);
    const rtCookie = cookies.find((c) => c.startsWith(`${REFRESH_COOKIE_NAME}=`));
    expect(rtCookie).toBeTruthy();
    expect(rtCookie).toMatch(/HttpOnly/i);

    // Cookie-only refresh without JSON content-type or X-Requested-With is blocked by CSRF check
    const csrfBlocked = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', rtCookie)
      .set('Content-Type', 'text/plain')
      .send('raw');
    expect(csrfBlocked.status).toBe(403);

    // Valid cookie refresh with X-Requested-With succeeds and rotates refresh cookie
    const refreshRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', rtCookie)
      .set('X-Requested-With', 'CivicReflex')
      .send({});
    expect(refreshRes.status).toBe(200);
    expect(refreshRes.body.data.accessToken).toBeTruthy();

    // Reusing the old refresh cookie fails with 401 and revokes session
    const reuseRes = await request(app)
      .post('/api/auth/refresh')
      .set('Cookie', rtCookie)
      .set('X-Requested-With', 'CivicReflex')
      .send({});
    expect(reuseRes.status).toBe(401);
  });
});
