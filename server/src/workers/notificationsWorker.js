/**
 * src/workers/notificationsWorker.js
 *
 * Purpose:
 * BullMQ Worker that processes jobs from the `notifications` queue.
 * Each job carries a typed notification payload:
 *   { type, userId?, recipientEmail?, subject?, body?, pushToken?, ... }
 *
 * Supported channels (stubs – real sending in feature/notifications):
 *   • email  – Nodemailer / SendGrid
 *   • push   – Firebase Cloud Messaging
 *   • sms    – Twilio
 *   • in-app – Stored in DB, surfaced via WebSocket / polling
 *
 * Current state: PLACEHOLDER – logs the job and returns.
 * Real dispatch logic will be added in feature/notifications.
 *
 * Dead-letter routing:
 * Exhausted jobs are routed to the dead-letter queue via routeToDlq().
 */

const { Worker } = require('bullmq');
const { redisConnection } = require('../queues/redisConnection');
const { routeToDlq } = require('../queues/deadLetter');
const logger = require('../config/logger');

/**
 * Creates and returns the notifications Worker instance.
 *
 * @param {number} [concurrency=10]
 * @returns {import('bullmq').Worker}
 */
const createNotificationsWorker = (concurrency = 10) => {
  const worker = new Worker(
    'notifications',
    async (job) => {
      const jobLogger = logger.child({
        queue: 'notifications',
        jobId: job.id,
        jobName: job.name,
        notificationType: job.data?.type,
        userId: job.data?.userId,
        attempt: job.attemptsMade + 1
      });

      jobLogger.info('Processing notification job');

      // ── TODO (feature/notifications) ──────────────────────────────────────
      // Switch on job.data.type to dispatch the notification:
      //
      // switch (job.data.type) {
      //   case 'email':
      //     await sendEmail(job.data); break;
      //   case 'push':
      //     await sendPushNotification(job.data); break;
      //   case 'sms':
      //     await sendSms(job.data); break;
      //   case 'in-app':
      //     await storeInAppNotification(job.data); break;
      //   default:
      //     throw new Error(`Unknown notification type: ${job.data.type}`);
      // }
      //
      // After sending, optionally update the Notification record in MongoDB
      // ─────────────────────────────────────────────────────────────────────

      jobLogger.info(
        { type: job.data?.type, userId: job.data?.userId },
        'Notification placeholder – job processed successfully'
      );
    },
    {
      connection: redisConnection,
      concurrency
    }
  );

  worker.on('completed', (job) => {
    logger.debug(
      { queue: 'notifications', jobId: job.id, type: job.data?.type },
      'Job completed'
    );
  });

  worker.on('failed', async (job, error) => {
    const isExhausted = job.attemptsMade >= (job.opts?.attempts ?? 1);
    logger.error(
      {
        queue: 'notifications',
        jobId: job.id,
        type: job.data?.type,
        attempt: job.attemptsMade,
        err: error
      },
      isExhausted ? 'Job exhausted all attempts' : 'Job failed – will retry'
    );

    if (isExhausted) {
      await routeToDlq(job, error);
    }
  });

  worker.on('error', (err) => {
    logger.error({ queue: 'notifications', err }, 'Worker error');
  });

  return worker;
};

module.exports = { createNotificationsWorker };
