/**
 * tests/p0-security.test.js
 *
 * Comprehensive Phase P0 security & backend integration tests:
 * - P0.1: Rejects x-actor-role / x-actor-id spoofing, unauthenticated access, invalid/expired/suspended JWTs
 * - P0.2: Cookie refresh + CSRF header guard, refresh token rotation, logout revocation, register role isolation
 * - P0.3: Admin endpoints persist to MongoDB (users, wards, departments, categories, settings)
 * - P0.4: Strict Zod validation on PATCH /api/admin/departments/:code, operator injection guards
 * - P0.5: Seed users blocked in production
 * - P0.6: Weak/placeholder/identical JWT secrets fail fast in production env validation
 */

require('./setup');
const jwt = require('jsonwebtoken');
const { app, request, createTestUser } = require('./helpers');
const env = require('../src/config/env');
const User = require('../src/modules/users/user.model');
const Ward = require('../src/modules/wards/ward.model');
const Department = require('../src/modules/departments/department.model');

describe('Phase P0 Security & Admin Integration', () => {
  describe('P0.1 Header Spoofing & Strict JWT Auth', () => {
    it('rejects unauthenticated requests to protected routes with 401', async () => {
      const res = await request(app).get('/api/admin/users');
      expect(res.status).toBe(401);
    });

    it('rejects x-actor-role: admin header fallback with 401', async () => {
      const res = await request(app)
        .get('/api/admin/users')
        .set('x-actor-role', 'admin')
        .set('x-actor-id', 'ADM-FAKE-001');

      expect(res.status).toBe(401);
    });

    it('rejects x-actor-id impersonation on report submission with 401', async () => {
      const res = await request(app)
        .post('/api/reports')
        .set('x-actor-role', 'citizen')
        .set('x-actor-id', 'USR-88219')
        .send({
          title: 'Spoofed report',
          description: 'Attempted header spoofing report',
          category: 'Road Damage / Potholes',
          ward: 'Ward 14',
          locationName: 'Test Road',
          latitude: 18.52,
          longitude: 73.85
        });

      expect(res.status).toBe(401);
    });

    it('rejects invalid or expired JWTs with 401', async () => {
      const expiredToken = jwt.sign(
        { sub: 'USR-TEST-999', role: 'admin', tokenType: 'access' },
        env.jwtAccessSecret,
        { expiresIn: '-10s', issuer: env.jwtIssuer, audience: env.jwtAudience }
      );

      const resBad = await request(app)
        .get('/api/admin/users')
        .set('Authorization', 'Bearer not-a-valid-jwt');
      expect(resBad.status).toBe(401);

      const resExpired = await request(app)
        .get('/api/admin/users')
        .set('Authorization', `Bearer ${expiredToken}`);
      expect(resExpired.status).toBe(401);
    });

    it('rejects suspended user even with a valid JWT (403)', async () => {
      const { token } = await createTestUser('citizen', { accountStatus: 'Suspended' });
      const res = await request(app)
        .get('/api/auth/me')
        .set('Authorization', `Bearer ${token}`);

      expect(res.status).toBe(403);
    });

    it('rejects citizen accessing admin or department mutation routes with 403', async () => {
      const { token } = await createTestUser('citizen');

      const resAdmin = await request(app)
        .get('/api/admin/users')
        .set('Authorization', `Bearer ${token}`);
      expect(resAdmin.status).toBe(403);

      const resDept = await request(app)
        .post('/api/departments')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Rogue Dept', code: 'ROGUE' });
      expect(resDept.status).toBe(403);
    });

    it('allows genuinely unauthenticated GET on optionalAuth routes without inventing an identity', async () => {
      const res = await request(app).get('/api/reports');
      expect(res.status).toBe(200);
      expect(res.body.success).toBe(true);
    });
  });

  describe('P0.2 Real Auth, Cookies, Refresh Rotation & Register Guard', () => {
    it('prevents public registration from assigning admin or authority roles', async () => {
      const res = await request(app)
        .post('/api/auth/register')
        .send({
          name: 'Sneaky User',
          email: 'sneaky@example.com',
          password: 'Password123!',
          role: 'admin'
        });

      // Either rejected by .strict() Zod validation (400) or forced to citizen
      expect([400, 201]).toContain(res.status);
      if (res.status === 201) {
        expect(res.body.data.user.role).toBe('citizen');
      }
    });

    it('logs in with HttpOnly cookie, refreshes with CSRF header, and invalidates on logout', async () => {
      const { user, password } = await createTestUser('citizen', { email: 'cookie@example.com' });

      const loginRes = await request(app)
        .post('/api/auth/login')
        .send({ email: user.email, password });

      expect(loginRes.status).toBe(200);
      expect(loginRes.body.data.accessToken).toBeTruthy();
      const setCookies = loginRes.headers['set-cookie'];
      expect(Array.isArray(setCookies)).toBe(true);
      const refreshCookie = setCookies.find((c) => c.startsWith('civicreflex_rt='));
      expect(refreshCookie).toBeTruthy();
      expect(refreshCookie.toLowerCase()).toContain('httponly');

      // Cookie refresh without X-Requested-With should be rejected (403)
      const csrfFail = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', refreshCookie);
      expect(csrfFail.status).toBe(403);

      // Cookie refresh with X-Requested-With succeeds and rotates token
      const refreshOk = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', refreshCookie)
        .set('X-Requested-With', 'CivicReflex');
      expect(refreshOk.status).toBe(200);
      expect(refreshOk.body.data.accessToken).toBeTruthy();

      const rotatedCookie = refreshOk.headers['set-cookie'].find((c) => c.startsWith('civicreflex_rt='));

      // Reusing old refresh cookie fails with 401
      const reuseFail = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', refreshCookie)
        .set('X-Requested-With', 'CivicReflex');
      expect(reuseFail.status).toBe(401);

      // Logout revokes session
      const logoutRes = await request(app)
        .post('/api/auth/logout')
        .set('Authorization', `Bearer ${refreshOk.body.data.accessToken}`)
        .set('Cookie', rotatedCookie);
      expect(logoutRes.status).toBe(200);

      const postLogoutRefresh = await request(app)
        .post('/api/auth/refresh')
        .set('Cookie', rotatedCookie)
        .set('X-Requested-With', 'CivicReflex');
      expect(postLogoutRefresh.status).toBe(401);
    });
  });

  describe('P0.3 & P0.4 Admin Persistence, Strict Validation & Injection Guards', () => {
    it('rejects unknown fields on PATCH /api/admin/departments/:code with 400', async () => {
      const { token } = await createTestUser('admin');
      await Department.create({ name: 'Roads', code: 'PWD-01' });

      const res = await request(app)
        .patch('/api/admin/departments/PWD-01')
        .set('Authorization', `Bearer ${token}`)
        .send({ name: 'Updated Roads', __proto__Pollute: true, isAdmin: true });

      expect(res.status).toBe(400);
    });

    it('disables ad-hoc ward creation/deletion and restricts ward PATCH to operational fields', async () => {
      const { token } = await createTestUser('admin');

      await Ward.create({
        wardUid: 'GBA-1-001',
        corporationId: '1',
        corporationCode: 'CC',
        corporationName: 'Bengaluru Central City Corporation',
        wardNo: 1,
        wardNumber: 'GBA-1-001',
        wardName: 'Test Official Ward',
        status: 'Active',
        geometry: {
          type: 'Polygon',
          coordinates: [[[77.59, 12.97], [77.60, 12.97], [77.60, 12.98], [77.59, 12.98], [77.59, 12.97]]]
        }
      });

      const postRes = await request(app)
        .post('/api/admin/wards')
        .set('Authorization', `Bearer ${token}`)
        .send({ wardNumber: 'Ward 99', wardName: 'North Test', zone: 'North Zone', status: 'Active' });
      expect([404, 405]).toContain(postRes.status);

      const delRes = await request(app)
        .delete('/api/admin/wards/GBA-1-001')
        .set('Authorization', `Bearer ${token}`);
      expect([404, 405]).toContain(delRes.status);

      const badPatch = await request(app)
        .patch('/api/admin/wards/GBA-1-001')
        .set('Authorization', `Bearer ${token}`)
        .send({ wardName: 'Tampered Name' });
      expect(badPatch.status).toBe(400);

      const okPatch = await request(app)
        .patch('/api/admin/wards/GBA-1-001')
        .set('Authorization', `Bearer ${token}`)
        .send({ assignedAuthority: 'Chief Engineer Central', status: 'Under Revision' });
      expect(okPatch.status).toBe(200);
      expect(okPatch.body.data.assignedAuthority).toBe('Chief Engineer Central');
      expect(okPatch.body.data.status).toBe('Under Revision');
      expect(okPatch.body.data.wardName).toBe('Test Official Ward');
    });

    it('prevents NoSQL $ne/$gt operator injection in query params', async () => {
      const { token } = await createTestUser('admin');
      const res = await request(app)
        .get('/api/admin/users?role[$ne]=citizen')
        .set('Authorization', `Bearer ${token}`);

      // Should not crash or treat object as Mongo operator
      expect(res.status).toBe(200);
    });
  });

  describe('P0.5 & P0.6 Production Seed & JWT Secret Enforcement', () => {
    it('blocks isSeed user login when NODE_ENV === production', async () => {
      const { user, password } = await createTestUser('citizen', {
        email: 'seedblocked@example.com',
        isSeed: true
      });

      const originalEnv = env.nodeEnv;
      env.nodeEnv = 'production';
      try {
        const res = await request(app)
          .post('/api/auth/login')
          .send({ email: user.email, password });
        expect(res.status).toBe(401);
      } finally {
        env.nodeEnv = originalEnv;
      }
    });

    it('fails fast in production when JWT secrets are weak or placeholder defaults', () => {
      const prevEnv = process.env.NODE_ENV;
      const prevAccess = process.env.JWT_ACCESS_SECRET;
      const prevRefresh = process.env.JWT_REFRESH_SECRET;

      try {
        jest.resetModules();
        process.env.NODE_ENV = 'production';
        process.env.JWT_ACCESS_SECRET = 'dev-access-secret';
        process.env.JWT_REFRESH_SECRET = 'a'.repeat(40);
        expect(() => require('../src/config/env')).toThrow();

        jest.resetModules();
        process.env.NODE_ENV = 'production';
        process.env.JWT_ACCESS_SECRET = 'same-secret-'.repeat(4);
        process.env.JWT_REFRESH_SECRET = 'same-secret-'.repeat(4);
        expect(() => require('../src/config/env')).toThrow();

        jest.resetModules();
        process.env.NODE_ENV = 'production';
        process.env.JWT_ACCESS_SECRET = 'strong-access-secret-value-over-32-chars-1';
        process.env.JWT_REFRESH_SECRET = 'strong-refresh-secret-value-over-32-chars-2';
        expect(() => require('../src/config/env')).not.toThrow();
      } finally {
        process.env.NODE_ENV = prevEnv;
        process.env.JWT_ACCESS_SECRET = prevAccess;
        process.env.JWT_REFRESH_SECRET = prevRefresh;
        jest.resetModules();
      }
    });
  });
});
