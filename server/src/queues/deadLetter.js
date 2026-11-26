/**
 * src/queues/deadLetter.js
 *
 * Purpose:
 * Helper utilities for the dead-letter queue (DLQ):
 *
 *   • routeToDlq(job, error)      – Called from a failed-job event handler;
 *                                   copies metadata to the dead-letter queue.
 *   • listDeadLetterJobs(limit)   – Returns up to `limit` waiting DLQ jobs.
 *   • replayDeadLetterJob(dlqJobId) – Re-enqueues a DLQ job onto its original
 *                                   queue so it can be retried by an operator.
 */

const { deadLetterQueue } = require('./queueDefinitions');
const {
  classificationQueue,
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue
} = require('./queueDefinitions');
const logger = require('../config/logger');

/** Map original queue names → live Queue instances for replay */
const QUEUE_MAP = {
  classification: classificationQueue,
  'duplicate-detection': duplicateDetectionQueue,
  sla: slaQueue,
  notifications: notificationsQueue
};

// ─── Route to DLQ ─────────────────────────────────────────────────────────────

/**
 * Copies a failed job's essential metadata into the dead-letter queue.
 * Call this from a Worker `failed` event listener after all attempts are spent.
 *
 * @param {import('bullmq').Job} job   - The exhausted BullMQ job
 * @param {Error}                error - Final failure reason
 * @returns {Promise<import('bullmq').Job>} The DLQ job
 */
const routeToDlq = async (job, error) => {
  const dlqPayload = {
    originalQueue: job.queueName,
    originalJobName: job.name,
    originalJobId: job.id,
    data: job.data,
    failedReason: error?.message ?? String(error),
    stackTrace: error?.stack ?? null,
    attemptsMade: job.attemptsMade,
    failedAt: new Date().toISOString()
  };

  logger.error(
    {
      originalQueue: job.queueName,
      originalJobId: job.id,
      reportId: job.data?.reportId,
      failedReason: dlqPayload.failedReason
    },
    '[DLQ] Job exhausted all attempts – routing to dead-letter queue'
  );

  return deadLetterQueue.add('dead-letter-job', dlqPayload, {
    // Deterministic ID: prevents flooding DLQ with duplicates on rapid restarts
    jobId: `dlq:${job.queueName}:${job.id}`
  });
};

// ─── List DLQ jobs ────────────────────────────────────────────────────────────

/**
 * Returns waiting jobs in the dead-letter queue (most recent first).
 *
 * @param {number} [limit=50]
 * @returns {Promise<import('bullmq').Job[]>}
 */
const listDeadLetterJobs = async (limit = 50) => {
  // 'wait' is the state for jobs that haven't been picked up by any worker
  const jobs = await deadLetterQueue.getJobs(['wait', 'waiting'], 0, limit - 1);
  return jobs;
};

// ─── Replay a DLQ job ─────────────────────────────────────────────────────────

/**
 * Re-enqueues a DLQ job back onto its original queue so it can be retried.
 * Removes the DLQ entry on success.
 *
 * @param {string} dlqJobId - The BullMQ job ID in the dead-letter queue
 * @returns {Promise<{ replayed: boolean; newJobId: string | undefined }>}
 */
const replayDeadLetterJob = async (dlqJobId) => {
  const dlqJob = await deadLetterQueue.getJob(dlqJobId);

  if (!dlqJob) {
    logger.warn({ dlqJobId }, '[DLQ] Replay requested for unknown job');
    return { replayed: false, newJobId: undefined };
  }

  const { originalQueue, originalJobName, data } = dlqJob.data;
  const targetQueue = QUEUE_MAP[originalQueue];

  if (!targetQueue) {
    logger.error(
      { dlqJobId, originalQueue },
      '[DLQ] Cannot replay – original queue not recognised'
    );
    return { replayed: false, newJobId: undefined };
  }

  const newJob = await targetQueue.add(originalJobName, data, {
    // Fresh attempts; no inherited jobId so BullMQ treats it as a new job
  });

  logger.info(
    { dlqJobId, originalQueue, newJobId: newJob.id },
    '[DLQ] Job replayed onto original queue'
  );

  // Clean up the DLQ entry
  await dlqJob.remove();

  return { replayed: true, newJobId: newJob.id };
};

module.exports = {
  routeToDlq,
  listDeadLetterJobs,
  replayDeadLetterJob
};
