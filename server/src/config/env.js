/**
 * src/config/env.js
 *
 * Purpose:
 * Centralizes all environment variable loading and validation.
 * Instead of calling `process.env.VARIABLE_NAME` across multiple files,
 * we import variables from this single module. This makes the codebase
 * cleaner, easier to maintain, and provides fallback default values.
 */

const path = require('path');
const dotenv = require('dotenv');

// Load environment variables from the .env file in the server root directory
dotenv.config({ path: path.resolve(__dirname, '../../.env') });

const nodeEnv = process.env.NODE_ENV || 'development';

const DEV_DEFAULT_SECRETS = new Set([
  'dev-access-secret-key-change-in-prod',
  'dev-refresh-secret-key-change-in-prod',
  'your_jwt_access_secret_here_min_32_chars',
  'your_jwt_refresh_secret_here_min_32_chars',
  'secret',
  'changeme'
]);

const rawAccessSecret = (process.env.JWT_ACCESS_SECRET || '').trim();
const rawRefreshSecret = (process.env.JWT_REFRESH_SECRET || '').trim();

// Fail safely in production if JWT secrets are missing or using development defaults
if (nodeEnv === 'production') {
  const isAccessInvalid = !rawAccessSecret || DEV_DEFAULT_SECRETS.has(rawAccessSecret);
  const isRefreshInvalid = !rawRefreshSecret || DEV_DEFAULT_SECRETS.has(rawRefreshSecret);

  if (isAccessInvalid || isRefreshInvalid) {
    throw new Error(
      '[FATAL] Production startup aborted: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be set to secure production secrets and cannot use development defaults when NODE_ENV=production.'
    );
  }
}

module.exports = {
  // Port number on which the Express HTTP server will listen
  port: process.env.PORT || 5000,

  // MongoDB connection connection string (URI)
  mongoUri: process.env.MONGO_URI,

  // Allowed frontend client URL for Cross-Origin Resource Sharing (CORS)
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',

  // Current runtime environment ('development', 'production', or 'test')
  nodeEnv,

  // JWT Configuration
  jwtAccessSecret: rawAccessSecret || 'dev-access-secret-key-change-in-prod',
  jwtRefreshSecret: rawRefreshSecret || 'dev-refresh-secret-key-change-in-prod',
  accessTtl: process.env.ACCESS_TTL || '15m',
  refreshTtl: process.env.REFRESH_TTL || '7d',

  // Redis connection settings (used by BullMQ / ioredis)
  // Supports direct REDIS_URL (e.g. redis:// or rediss:// for Render / cloud Redis) or host/port config
  redisUrl: process.env.REDIS_URL || undefined,
  redisHost: process.env.REDIS_HOST || '127.0.0.1',
  redisPort: parseInt(process.env.REDIS_PORT || '6379', 10),
  redisPassword: process.env.REDIS_PASSWORD || undefined,
  redisDb: parseInt(process.env.REDIS_DB || '0', 10),

  // Worker concurrency (jobs processed in parallel per queue)
  workerConcurrencyClassification: parseInt(
    process.env.WORKER_CONCURRENCY_CLASSIFICATION || '5',
    10
  ),
  workerConcurrencyDuplicateDetection: parseInt(
    process.env.WORKER_CONCURRENCY_DUPLICATE_DETECTION || '3',
    10
  ),
  workerConcurrencySla: parseInt(process.env.WORKER_CONCURRENCY_SLA || '5', 10),
  workerConcurrencyNotifications: parseInt(
    process.env.WORKER_CONCURRENCY_NOTIFICATIONS || '10',
    10
  ),

  // Log level
  logLevel: process.env.LOG_LEVEL || 'info'
};
