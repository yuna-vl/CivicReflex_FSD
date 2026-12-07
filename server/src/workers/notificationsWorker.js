/**
 * src/workers/notificationsWorker.js
 *
 * Purpose:
 * BullMQ Worker that processes jobs from the `notifications` queue.
 * Phase 2 supports email delivery (behind feature flags) and updates
 * Notification.emailDelivery status in MongoDB. SMS/WhatsApp/Push are
 * intentionally skipped in Phase 2.
 *
 * Dead-letter routing:
 * Exhausted jobs are routed to the dead-letter queue via routeToDlq().
 */

const { Worker } = require('bullmq');
const mongoose = require('mongoose');
const { redisConnection } = require('../queues/redisConnection');
const deadLetter = require('../queues/deadLetter');
const logger = require('../config/logger');
const User = require('../modules/users/user.model');
const Notification = require('../modules/notifications/notification.model');
const { sendTemplatedEmail } = require('../modules/notifications/email.service');
const { processPendingOutboxEvents } = require('../modules/notifications/outbox.service');

const UNSUPPORTED_PHASE2_CHANNELS = new Set(['sms', 'whatsapp', 'push']);

const updateDeliveryRecord = async (notificationId, updateFields, incrementAttempts = false) => {
  if (!notificationId || !mongoose.Types.ObjectId.isValid(notificationId)) return;
  const updateOp = { $set: updateFields };
  if (incrementAttempts) {
    updateOp.$inc = { 'emailDelivery.attempts': 1 };
  }
  await Notification.updateOne({ _id: notificationId }, updateOp);
};

/**
 * Core job processor exported for both BullMQ worker execution and deterministic unit testing.
 */
const processNotificationJob = async (job) => {
  const payload = job?.data || {};
  const { type, notificationId, userId, categoryKey, data, ...rest } = payload;

  if (!type) {
    throw new Error('Notification job missing required "type" field');
  }

  if (type === 'outbox-sweep') {
    const outboxStats = await processPendingOutboxEvents({
      batchSize: payload.batchSize || 25,
      workerId: `notif-worker-${process.pid}`
    });
    return { status: 'completed', type: 'outbox-sweep', ...outboxStats };
  }

  if (UNSUPPORTED_PHASE2_CHANNELS.has(type)) {
    logger.info({ jobId: job?.id, type }, 'Skipping unsupported channel in Phase 2');
    return { status: 'skipped', reason: `Channel ${type} not enabled in Phase 2` };
  }

  if (!userId) {
    return { status: 'skipped', reason: 'No userId in notification job payload' };
  }

  const userQuery = mongoose.Types.ObjectId.isValid(userId)
    ? { _id: userId }
    : { userCode: String(userId) };
  const user = await User.findOne(userQuery).select(
    '_id userCode name email role department preferredLanguage notificationPreferences isSeed accountStatus'
  );

  if (!user) {
    await updateDeliveryRecord(notificationId, {
      'emailDelivery.status': 'skipped',
      'emailDelivery.lastError': 'Recipient user not found'
    });
    return { status: 'skipped', reason: 'Recipient user not found' };
  }

  const eventType = data?.eventType || (type === 'email' ? payload.templateId || 'status_change' : type);

  try {
    const result = await sendTemplatedEmail({
      user,
      eventType,
      categoryKey: categoryKey || 'ticketUpdates',
      data: data || rest
    });

    await updateDeliveryRecord(
      notificationId,
      {
        'emailDelivery.status': result.status === 'sent' ? 'sent' : 'skipped',
        'emailDelivery.sentAt': result.status === 'sent' ? new Date() : null,
        'emailDelivery.lastError': result.reason || null
      },
      result.status === 'sent'
    );

    return result;
  } catch (err) {
    await updateDeliveryRecord(
      notificationId,
      {
        'emailDelivery.status': 'failed',
        'emailDelivery.lastError': err.message
      },
      true
    );
    throw err;
  }
};

const handleFailedNotificationJob = async (job, error) => {
  const isExhausted = (job?.attemptsMade ?? 0) >= (job?.opts?.attempts ?? 1);
  logger.error(
    {
      queue: 'notifications',
      jobId: job?.id,
      type: job?.data?.type,
      attempt: job?.attemptsMade,
      err: error
    },
    isExhausted ? 'Job exhausted all attempts' : 'Job failed – will retry'
  );

  if (isExhausted) {
    await deadLetter.routeToDlq(job, error);
  }
  return { isExhausted };
};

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
      const result = await processNotificationJob(job);
      jobLogger.info(
        { type: job.data?.type, userId: job.data?.userId, status: result?.status },
        'Notification job processed'
      );
      return result;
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

  worker.on('failed', handleFailedNotificationJob);

  worker.on('error', (err) => {
    logger.error({ queue: 'notifications', err }, 'Worker error');
  });

  return worker;
};

module.exports = {
  createNotificationsWorker,
  processNotificationJob,
  handleFailedNotificationJob
};
