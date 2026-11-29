/**
 * src/config/logger.js
 *
 * Purpose:
 * Creates and exports the shared Pino logger instance used across the entire
 * server – both the API process and the worker process import from here.
 *
 * Usage:
 *   const logger = require('./config/logger');
 *   logger.info({ reportId }, 'Report enqueued');
 */

const pino = require('pino');
const { nodeEnv } = require('./env');

const isDev = nodeEnv !== 'production';

const logger = pino(
  isDev
    ? {
        // Human-readable output during development
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
            ignore: 'pid,hostname'
          }
        },
        level: process.env.LOG_LEVEL || 'debug'
      }
    : {
        // Structured JSON in production
        level: process.env.LOG_LEVEL || 'info'
      }
);

module.exports = logger;
