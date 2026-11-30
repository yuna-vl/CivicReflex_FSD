/**
 * src/queues/redisConnection.js
 *
 * Purpose:
 * Creates and exports the shared ioredis connection used by BullMQ queues and
 * workers throughout the application. A single ioredis instance is reused to
 * minimise open connections.
 *
 * Supports both standalone REDIS_URL (including rediss:// TLS connections for
 * managed cloud Redis like Render / Upstash) and host/port/password config for local Redis.
 *
 * BullMQ requirement: maxRetriesPerRequest MUST be null for blocking commands
 * such as BLPOP that BullMQ relies on internally.
 *
 * Usage:
 *   const { redisConnection } = require('./redisConnection');
 */

const { Redis } = require('ioredis');
const { redisUrl, redisHost, redisPort, redisPassword, redisDb } = require('../config/env');
const logger = require('../config/logger');

const commonOptions = {
  // Required by BullMQ – disables ioredis's built-in retry limit so BullMQ
  // can manage its own retry strategy for blocking commands.
  maxRetriesPerRequest: null,
  // Keep retrying connection indefinitely (every 500 ms, up to 20 retries
  // before giving up on a single attempt)
  retryStrategy: (times) => Math.min(times * 100, 3000),
  enableReadyCheck: false
};

let redisConnection;
let logTarget;

if (redisUrl && redisUrl.trim() !== '') {
  const urlOptions = { ...commonOptions };
  if (redisUrl.startsWith('rediss://')) {
    urlOptions.tls = {
      rejectUnauthorized: process.env.REDIS_TLS_REJECT_UNAUTHORIZED === 'true'
    };
  }
  redisConnection = new Redis(redisUrl, urlOptions);
  logTarget = `REDIS_URL (${redisUrl.startsWith('rediss://') ? 'TLS active' : 'plain'})`;
} else {
  const connectionOptions = {
    ...commonOptions,
    host: redisHost,
    port: redisPort,
    db: redisDb
  };

  if (redisPassword) {
    connectionOptions.password = redisPassword;
  }

  redisConnection = new Redis(connectionOptions);
  logTarget = `${redisHost}:${redisPort}`;
}

redisConnection.on('connect', () =>
  logger.info({ target: logTarget }, '[Redis] Connected')
);
redisConnection.on('ready', () => logger.debug('[Redis] Ready'));
redisConnection.on('error', (err) => logger.error({ err }, '[Redis] Connection error'));
redisConnection.on('close', () => logger.warn('[Redis] Connection closed'));
redisConnection.on('reconnecting', () => logger.info('[Redis] Reconnecting…'));

module.exports = { redisConnection };
