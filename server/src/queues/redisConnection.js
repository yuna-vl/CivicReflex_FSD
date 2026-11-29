/**
 * src/queues/redisConnection.js
 *
 * Purpose:
 * Creates and exports the shared ioredis connection used by BullMQ queues and
 * workers throughout the application. A single ioredis instance is reused to
 * minimise open connections.
 *
 * BullMQ requirement: maxRetriesPerRequest MUST be null for blocking commands
 * such as BLPOP that BullMQ relies on internally.
 *
 * Usage:
 *   const { redisConnection } = require('./redisConnection');
 */

const { Redis } = require('ioredis');
const { redisHost, redisPort, redisPassword, redisDb } = require('../config/env');
const logger = require('../config/logger');

/** @type {import('ioredis').RedisOptions} */
const connectionOptions = {
  host: redisHost,
  port: redisPort,
  db: redisDb,
  // Required by BullMQ – disables ioredis's built-in retry limit so BullMQ
  // can manage its own retry strategy for blocking commands.
  maxRetriesPerRequest: null,
  // Keep retrying connection indefinitely (every 500 ms, up to 20 retries
  // before giving up on a single attempt)
  retryStrategy: (times) => Math.min(times * 100, 3000),
  enableReadyCheck: false
};

if (redisPassword) {
  connectionOptions.password = redisPassword;
}

const redisConnection = new Redis(connectionOptions);

redisConnection.on('connect', () =>
  logger.info({ host: redisHost, port: redisPort }, '[Redis] Connected')
);
redisConnection.on('ready', () => logger.debug('[Redis] Ready'));
redisConnection.on('error', (err) => logger.error({ err }, '[Redis] Connection error'));
redisConnection.on('close', () => logger.warn('[Redis] Connection closed'));
redisConnection.on('reconnecting', () => logger.info('[Redis] Reconnecting…'));

module.exports = { redisConnection };
