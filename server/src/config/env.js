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

// Fail safely in production if JWT secrets are missing, weak, identical, or using development defaults
if (nodeEnv === 'production') {
  const isAccessInvalid =
    !rawAccessSecret ||
    rawAccessSecret.length < 32 ||
    DEV_DEFAULT_SECRETS.has(rawAccessSecret);
  const isRefreshInvalid =
    !rawRefreshSecret ||
    rawRefreshSecret.length < 32 ||
    DEV_DEFAULT_SECRETS.has(rawRefreshSecret);

  if (isAccessInvalid || isRefreshInvalid) {
    throw new Error(
      '[FATAL] Production startup aborted: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be at least 32 characters long and cannot use development defaults when NODE_ENV=production.'
    );
  }

  if (rawAccessSecret === rawRefreshSecret) {
    throw new Error(
      '[FATAL] Production startup aborted: JWT_ACCESS_SECRET and JWT_REFRESH_SECRET must be distinct values.'
    );
  }
}

const resolveTrustProxy = (rawValue, envName) => {
  if (rawValue === undefined || rawValue === null || String(rawValue).trim() === '') {
    return envName === 'production' ? 1 : false;
  }
  const normalized = String(rawValue).trim().toLowerCase();
  if (normalized === 'false' || normalized === '0') return false;
  if (normalized === 'true') return 1; // Safe single-hop proxy trust (never blind true)
  if (/^\d+$/.test(normalized)) return Math.max(1, parseInt(normalized, 10));
  return String(rawValue).trim();
};

const rawCookieSameSite = (process.env.COOKIE_SAME_SITE || '').trim().toLowerCase();
const cookieSameSite = ['lax', 'strict', 'none'].includes(rawCookieSameSite)
  ? rawCookieSameSite
  : nodeEnv === 'production'
    ? 'none'
    : 'lax';

const cookieSecure =
  process.env.COOKIE_SECURE !== undefined
    ? process.env.COOKIE_SECURE === 'true'
    : nodeEnv === 'production' || cookieSameSite === 'none';

const cookieDomain = (process.env.COOKIE_DOMAIN || '').trim() || undefined;

module.exports = {
  // Port number on which the Express HTTP server will listen
  port: process.env.PORT || 5000,

  // Reverse proxy trust setting (e.g. 1 hop for Render/Nginx; false in local dev)
  trustProxy: resolveTrustProxy(process.env.TRUST_PROXY, nodeEnv),

  // Refresh cookie settings (Safari-compatible same-site Lax + COOKIE_DOMAIN when using shared eTLD+1 or proxy)
  cookieSameSite,
  cookieSecure,
  cookieDomain,

  // MongoDB connection connection string (URI)
  mongoUri: process.env.MONGO_URI,

  // Allowed frontend client URL for Cross-Origin Resource Sharing (CORS)
  clientUrl: process.env.CLIENT_URL || 'http://localhost:5173',

  // Current runtime environment ('development', 'production', or 'test')
  nodeEnv,

  // JWT Configuration
  jwtAccessSecret: rawAccessSecret || 'dev-access-secret-key-change-in-prod',
  jwtRefreshSecret: rawRefreshSecret || 'dev-refresh-secret-key-change-in-prod',
  jwtIssuer: process.env.JWT_ISSUER || 'civicreflex-api',
  jwtAudience: process.env.JWT_AUDIENCE || 'civicreflex-client',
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
  logLevel: process.env.LOG_LEVEL || 'info',

  // SLA Engine & Feature Flags (Phase 1)
  slaMonitoringEnabled: process.env.SLA_MONITORING_ENABLED === 'true',
  slaDryRun: process.env.SLA_DRY_RUN === 'true',
  slaSweepIntervalMs: parseInt(process.env.SLA_SWEEP_INTERVAL_MS || '600000', 10),
  slaAssignmentDeadlineHours: parseInt(process.env.SLA_ASSIGNMENT_DEADLINE_HOURS || '12', 10),
  slaWarningThresholdRatio: parseFloat(process.env.SLA_WARNING_THRESHOLD_RATIO || '0.8'),

  // Notification & Email Engine Feature Flags (Phase 2 — outbound disabled by default)
  inAppNotificationsEnabled: process.env.IN_APP_NOTIFICATIONS_ENABLED !== 'false',
  emailNotificationsEnabled: process.env.EMAIL_NOTIFICATIONS_ENABLED === 'true',
  notificationWorkerEnabled: process.env.NOTIFICATION_WORKER_ENABLED === 'true',
  dailyDigestEnabled: process.env.DAILY_DIGEST_ENABLED === 'true',
  outboxProcessorEnabled: process.env.OUTBOX_PROCESSOR_ENABLED === 'true',

  // Email Provider Configuration (credentials from env only)
  emailProvider: process.env.EMAIL_PROVIDER || 'disabled',
  emailFromAddress: process.env.EMAIL_FROM_ADDRESS || 'noreply@civicreflex.local',
  emailFromName: process.env.EMAIL_FROM_NAME || 'CivicReflex Portal',
  smtpHost: process.env.SMTP_HOST || '',
  smtpPort: parseInt(process.env.SMTP_PORT || '587', 10),
  smtpSecure: process.env.SMTP_SECURE === 'true',
  smtpUser: process.env.SMTP_USER || '',
  smtpPass: process.env.SMTP_PASS || '',

  // Duplicate Detection & Merge Engine Feature Flags (Phase 3 — disabled by default)
  duplicateDetectionEnabled: process.env.DUPLICATE_DETECTION_ENABLED === 'true',
  duplicateWorkerEnabled: process.env.DUPLICATE_WORKER_ENABLED === 'true',
  duplicateRadiusMeters: Math.min(
    50,
    Math.max(30, parseInt(process.env.DUPLICATE_RADIUS_METERS || '50', 10) || 50)
  ),
  duplicateWindowDays: Math.max(1, parseInt(process.env.DUPLICATE_WINDOW_DAYS || '30', 10) || 30),

  // Object Storage Configuration (S3-compatible / GCS Interop; credentials from env only)
  storageProvider: (process.env.STORAGE_PROVIDER || 'inline').trim().toLowerCase(),
  storageBucket: (process.env.STORAGE_BUCKET || '').trim(),
  storageRegion: (process.env.STORAGE_REGION || 'auto').trim(),
  storageEndpoint: (process.env.STORAGE_ENDPOINT || '').trim().replace(/\/+$/, ''),
  storageAccessKeyId: (process.env.STORAGE_ACCESS_KEY_ID || '').trim(),
  storageSecretAccessKey: (process.env.STORAGE_SECRET_ACCESS_KEY || '').trim(),
  storageMaxFileBytes: Math.max(
    1024,
    parseInt(process.env.STORAGE_MAX_FILE_BYTES || String(5 * 1024 * 1024), 10) || 5 * 1024 * 1024
  )
};
