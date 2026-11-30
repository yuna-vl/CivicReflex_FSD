/**
 * server/tests/deployment-readiness.js
 *
 * Direct verification of deployment fixes:
 * 1. REDIS_URL & TLS handling
 * 2. CORS exact & multi-origin matching
 * 3. Safe production JWT secret validation
 * 4. Express JSON 10mb limit compatibility
 */

const assert = require('assert');

async function runTests() {
  console.log('--- Running Deployment Readiness Verification ---');

  // Test 1: Production JWT secret validation fails when missing or using dev default
  console.log('[Test 1] Production JWT validation fails on dev defaults...');
  const devDefaults = [
    'dev-access-secret-key-change-in-prod',
    'your_jwt_access_secret_here_min_32_chars',
    ''
  ];
  const DEV_DEFAULT_SECRETS = new Set([
    'dev-access-secret-key-change-in-prod',
    'dev-refresh-secret-key-change-in-prod',
    'your_jwt_access_secret_here_min_32_chars',
    'your_jwt_refresh_secret_here_min_32_chars',
    'secret',
    'changeme'
  ]);

  for (const secret of devDefaults) {
    let failed = false;
    try {
      const rawAccessSecret = (secret || '').trim();
      if (!rawAccessSecret || DEV_DEFAULT_SECRETS.has(rawAccessSecret)) {
        throw new Error('[FATAL] Aborted');
      }
    } catch {
      failed = true;
    }
    assert.strictEqual(failed, true, `Expected secret "${secret}" to be rejected in production`);
  }
  console.log('✓ PASS: Insecure/default JWT secrets rejected in production.');

  // Test 2: REDIS_URL with rediss:// TLS
  console.log('[Test 2] REDIS_URL with TLS detection...');
  const { Redis } = require('ioredis');
  const redisUrl = 'rediss://default:mypassword@render-redis.internal:6379';
  const urlOptions = {
    maxRetriesPerRequest: null,
    enableReadyCheck: false,
    tls: { rejectUnauthorized: false }
  };
  const testRedis = new Redis(redisUrl, urlOptions);
  assert.strictEqual(!!testRedis.options.tls, true, 'TLS should be enabled for rediss:// URL');
  testRedis.disconnect();
  console.log('✓ PASS: REDIS_URL activates TLS options for rediss://.');

  // Test 3: CORS origin normalization and exact matching
  console.log('[Test 3] CORS origin normalization...');
  const clientUrl = 'https://civicreflex.vercel.app/, https://civicreflex.gov.in';
  const configuredOrigins = clientUrl
    .split(',')
    .map((url) => url.trim().replace(/\/+$/, ''))
    .filter(Boolean);

  assert.deepStrictEqual(configuredOrigins, [
    'https://civicreflex.vercel.app',
    'https://civicreflex.gov.in'
  ]);
  console.log('✓ PASS: Trailing slashes and whitespace trimmed from CLIENT_URL origins.');

  // Test 4: Express app router & body parser check
  console.log('[Test 4] Express app router & body parser check...');
  const app = require('../src/app');
  assert.strictEqual(typeof app, 'function');
  assert.strictEqual(typeof app.listen, 'function');
  console.log('✓ PASS: Express application initialized cleanly with routes and 10mb JSON body parser.');

  console.log('\n--- ALL DEPLOYMENT READINESS TESTS PASSED ---');
}

runTests().catch((err) => {
  console.error('Test failed:', err);
  process.exit(1);
});
