/**
 * worker.js  (server/worker.js)
 *
 * Standalone entry point for the async BullMQ worker & outbox process.
 * Run as a SEPARATE process from the API server:
 *   npm run worker --prefix server
 *   npm run worker:dev --prefix server
 */

const env = require('./src/config/env');
const os = require('os');
const mongoose = require('mongoose');
const connectDB = require('./src/config/db');
const logger = require('./src/config/logger');

const { createDuplicateDetectionWorker } = require('./src/workers/duplicateDetectionWorker');
const { createSlaWorker, registerSlaScheduler, markSlaWorkerShuttingDown } = require('./src/workers/slaWorker');
const { createNotificationsWorker } = require('./src/workers/notificationsWorker');
const { processPendingOutboxEvents } = require('./src/modules/notifications/outbox.service');
const { recoverPendingDuplicateChecks } = require('./src/modules/duplicates/duplicates.service');
const { initializeSlaSettings, getSlaSettingsStatus } = require('./src/modules/settings/settings.service');
const WorkerHeartbeat = require('./src/modules/workers/workerHeartbeat.model');

const {
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue,
  deadLetterQueue
} = require('./src/queues');

const WORKER_ID = `${os.hostname()}-${process.pid}`;
let workers = [];
let heartbeatTimer = null;
let outboxTimer = null;
let dupRecoveryTimer = null;

const recordHeartbeat = async (status = 'online') => {
  try {
    const update = {
      pid: process.pid,
      status,
      queues: workers.map((w) => w.name),
      flags: {
        slaMonitoringEnabled: env.slaMonitoringEnabled,
        notificationWorkerEnabled: env.notificationWorkerEnabled,
        emailNotificationsEnabled: env.emailNotificationsEnabled,
        outboxProcessorEnabled: env.outboxProcessorEnabled,
        duplicateDetectionEnabled: env.duplicateDetectionEnabled,
        duplicateWorkerEnabled: env.duplicateWorkerEnabled
      },
      lastHeartbeatAt: new Date()
    };
    if (status === 'stopped') {
      update.stoppedAt = new Date();
    }
    await WorkerHeartbeat.findOneAndUpdate(
      { workerId: WORKER_ID },
      { $set: update, $setOnInsert: { workerId: WORKER_ID, startedAt: new Date() } },
      { upsert: true }
    );
  } catch (err) {
    logger.warn({ err }, '[Worker] Heartbeat update failed (non-fatal)');
  }
};

let slaWorkerStarted = false;

const ensureSlaWorkerAndScheduler = async () => {
  const initRes = await initializeSlaSettings({ createIfMissing: true });
  if (!initRes.ok) {
    logger.error(
      { slaSettings: getSlaSettingsStatus() },
      '[Worker] SLA settings not initialized — deferring SLA worker & scheduler until configuration recovers'
    );
    return false;
  }

  if (!slaWorkerStarted) {
    workers.push(createSlaWorker(env.workerConcurrencySla));
    await registerSlaScheduler();
    slaWorkerStarted = true;
    logger.info('[Worker] SLA worker and scheduler started with validated MongoDB settings');
  }
  return true;
};

const startWorkers = async () => {
  await connectDB();

  workers = [
    createDuplicateDetectionWorker(env.workerConcurrencyDuplicateDetection),
    createNotificationsWorker(env.workerConcurrencyNotifications)
  ];

  // Initialize SLA settings BEFORE starting SLA worker or scheduler
  await ensureSlaWorkerAndScheduler();
  await recordHeartbeat('online');

  heartbeatTimer = setInterval(async () => {
    if (!slaWorkerStarted) {
      await ensureSlaWorkerAndScheduler().catch(() => {});
    }
    recordHeartbeat('online');
  }, 30000);
  if (heartbeatTimer.unref) heartbeatTimer.unref();

  if (env.outboxProcessorEnabled) {
    outboxTimer = setInterval(() => {
      processPendingOutboxEvents({ workerId: WORKER_ID }).catch((err) => {
        logger.error({ err }, '[Worker] Outbox sweep failed');
      });
    }, 10000);
    if (outboxTimer.unref) outboxTimer.unref();
    logger.info('[Worker] NotificationOutbox processor loop enabled (10s interval)');
  } else {
    logger.info('[Worker] OUTBOX_PROCESSOR_ENABLED is false — outbox loop not activated');
  }

  if (env.duplicateDetectionEnabled && env.duplicateWorkerEnabled) {
    dupRecoveryTimer = setInterval(() => {
      recoverPendingDuplicateChecks({ holderId: `dup-recovery-${WORKER_ID}` }).catch((err) => {
        logger.error({ err }, '[Worker] Duplicate recovery sweep failed');
      });
    }, 30000);
    if (dupRecoveryTimer.unref) dupRecoveryTimer.unref();
    logger.info('[Worker] Duplicate-detection Redis recovery sweeper enabled (30s interval)');
  }

  logger.info(
    {
      workerId: WORKER_ID,
      duplicateDetection: env.workerConcurrencyDuplicateDetection,
      sla: env.workerConcurrencySla,
      notifications: env.workerConcurrencyNotifications
    },
    '[Worker] All workers started'
  );
};

if (require.main === module) {
  startWorkers().catch((err) => {
    logger.error({ err }, '[Worker] Failed to start worker process');
    process.exit(1);
  });
}

const queues = [
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue,
  deadLetterQueue
];

const shutdown = async (signal) => {
  logger.warn({ signal, workerId: WORKER_ID }, '[Worker] Shutdown signal received – closing workers…');
  markSlaWorkerShuttingDown();
  if (heartbeatTimer) clearInterval(heartbeatTimer);
  if (outboxTimer) clearInterval(outboxTimer);
  if (dupRecoveryTimer) clearInterval(dupRecoveryTimer);

  try {
    await Promise.all(workers.map((w) => w.close()));
    await Promise.all(queues.map((q) => q.close()));
    await recordHeartbeat('stopped');

    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }
    logger.info('[Worker] Graceful shutdown complete');
    process.exit(0);
  } catch (err) {
    logger.error({ err }, '[Worker] Error during graceful shutdown');
    process.exit(1);
  }
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

module.exports = { startWorkers, ensureSlaWorkerAndScheduler, recordHeartbeat, shutdown };
