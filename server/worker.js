/**
 * worker.js  (server/worker.js)
 *
 * Purpose:
 * Standalone entry point for the async worker process.
 * Run as a SEPARATE process from the API server:
 *
 *   node server/worker.js          # production
 *   nodemon server/worker.js       # development
 *   npm run worker --prefix server  # via npm script
 *
 * This process starts all BullMQ workers (classification, duplicate-detection,
 * sla, notifications) and handles graceful shutdown on SIGTERM / SIGINT by
 * closing every worker and queue before exiting.
 *
 * Environment variables (with defaults):
 *   WORKER_CONCURRENCY_CLASSIFICATION     (default: 5)
 *   WORKER_CONCURRENCY_DUPLICATE_DETECTION (default: 3)
 *   WORKER_CONCURRENCY_SLA                (default: 5)
 *   WORKER_CONCURRENCY_NOTIFICATIONS      (default: 10)
 *   LOG_LEVEL                             (default: info)
 *   REDIS_HOST / REDIS_PORT / REDIS_PASSWORD / REDIS_DB
 */

// Load env vars before anything else
require('./src/config/env');

const logger = require('./src/config/logger');

const { createClassificationWorker } = require('./src/workers/classificationWorker');
const { createDuplicateDetectionWorker } = require('./src/workers/duplicateDetectionWorker');
const { createSlaWorker } = require('./src/workers/slaWorker');
const { createNotificationsWorker } = require('./src/workers/notificationsWorker');

const {
  classificationQueue,
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue,
  deadLetterQueue
} = require('./src/queues');

const {
  workerConcurrencyClassification,
  workerConcurrencyDuplicateDetection,
  workerConcurrencySla,
  workerConcurrencyNotifications
} = require('./src/config/env');

// ── Start workers ─────────────────────────────────────────────────────────────

logger.info('[Worker] Starting CivicReflex worker process…');

const workers = [
  createClassificationWorker(workerConcurrencyClassification),
  createDuplicateDetectionWorker(workerConcurrencyDuplicateDetection),
  createSlaWorker(workerConcurrencySla),
  createNotificationsWorker(workerConcurrencyNotifications)
];

logger.info(
  {
    classification: workerConcurrencyClassification,
    duplicateDetection: workerConcurrencyDuplicateDetection,
    sla: workerConcurrencySla,
    notifications: workerConcurrencyNotifications
  },
  '[Worker] All workers started – concurrency settings'
);

// ── Graceful shutdown ─────────────────────────────────────────────────────────

const queues = [
  classificationQueue,
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue,
  deadLetterQueue
];

/**
 * Gracefully shuts down all workers and queues, then exits.
 * Workers stop accepting new jobs immediately; in-flight jobs are allowed to
 * finish (or time out) before the process exits.
 *
 * @param {string} signal - The OS signal that triggered shutdown
 */
const shutdown = async (signal) => {
  logger.warn({ signal }, '[Worker] Shutdown signal received – closing workers…');

  try {
    // Close all workers in parallel (each waits for in-flight jobs)
    await Promise.all(workers.map((w) => w.close()));
    logger.info('[Worker] All workers closed');

    // Close all queue connections
    await Promise.all(queues.map((q) => q.close()));
    logger.info('[Worker] All queue connections closed');

    logger.info('[Worker] Graceful shutdown complete – goodbye');
    process.exit(0);
  } catch (err) {
    logger.error({ err }, '[Worker] Error during shutdown – forcing exit');
    process.exit(1);
  }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// Catch unhandled promise rejections so the process doesn't silently die
process.on('unhandledRejection', (reason) => {
  logger.error({ reason }, '[Worker] Unhandled promise rejection');
});

process.on('uncaughtException', (err) => {
  logger.error({ err }, '[Worker] Uncaught exception – shutting down');
  shutdown('uncaughtException').catch(() => process.exit(1));
});
