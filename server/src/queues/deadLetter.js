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
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue
} = require('./queueDefinitions');
const logger = require('../config/logger');

/** Map original queue names → live Queue instances for replay */
const QUEUE_MAP = {
  'duplicate-detection': duplicateDetectionQueue,
  sla: slaQueue,
  notifications: notificationsQueue
};

/** Explicit allowlist of supported job names per queue */
const ALLOWED_JOB_NAMES = {
  'duplicate-detection': new Set(['check-duplicate']),
  sla: new Set(['sla-sweep']),
  notifications: new Set(['send-notification', 'outbox-sweep'])
};

/**
 * Validates that the DLQ payload matches the expected schema for its queue and job name.
 */
const validateReplayPayload = (queueName, jobName, data) => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return false;
  }

  if (queueName === 'duplicate-detection' && jobName === 'check-duplicate') {
    return typeof data.reportId === 'string' && data.reportId.trim().length > 0;
  }

  if (queueName === 'sla' && jobName === 'sla-sweep') {
    return data.dryRun === undefined || typeof data.dryRun === 'boolean';
  }

  if (queueName === 'notifications' && jobName === 'send-notification') {
    return typeof data.type === 'string' && data.type.trim().length > 0;
  }

  if (queueName === 'notifications' && jobName === 'outbox-sweep') {
    return true;
  }

  return false;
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
 * Enforces queue allowlist, job-name allowlist, payload validation, and
 * idempotent replay protection.
 *
 * Shared return contract:
 *   { replayed: boolean, newJobId: string | null, queueName: string | null, reason?: string }
 *
 * @param {string} dlqJobId - The BullMQ job ID in the dead-letter queue
 * @returns {Promise<{ replayed: boolean; newJobId: string | null; queueName: string | null; reason?: string }>}
 */
const replayDeadLetterJob = async (dlqJobId) => {
  const cleanId = String(dlqJobId || '').trim();
  if (!cleanId) {
    return { replayed: false, newJobId: null, queueName: null, reason: 'invalid_job_id' };
  }

  const dlqJob = await deadLetterQueue.getJob(cleanId);

  if (!dlqJob) {
    logger.warn({ dlqJobId: cleanId }, '[DLQ] Replay requested for unknown job');
    return { replayed: false, newJobId: null, queueName: null, reason: 'not_found' };
  }

  const { originalQueue, originalJobName, data, replayedAt } = dlqJob.data || {};
  if (replayedAt) {
    logger.warn({ dlqJobId: cleanId, originalQueue }, '[DLQ] Duplicate replay blocked (replayedAt already set)');
    return { replayed: false, newJobId: null, queueName: originalQueue || null, reason: 'already_replayed' };
  }

  const targetQueue = QUEUE_MAP[originalQueue];
  if (!targetQueue) {
    logger.error(
      { dlqJobId: cleanId, originalQueue },
      '[DLQ] Cannot replay – original queue not in allowlist'
    );
    return { replayed: false, newJobId: null, queueName: originalQueue || null, reason: 'unsupported_queue' };
  }

  const allowedNames = ALLOWED_JOB_NAMES[originalQueue];
  if (!allowedNames || !allowedNames.has(originalJobName)) {
    logger.error(
      { dlqJobId: cleanId, originalQueue, originalJobName },
      '[DLQ] Cannot replay – job name not in allowlist'
    );
    return { replayed: false, newJobId: null, queueName: originalQueue, reason: 'unsupported_job_name' };
  }

  if (!validateReplayPayload(originalQueue, originalJobName, data)) {
    logger.error(
      { dlqJobId: cleanId, originalQueue, originalJobName },
      '[DLQ] Cannot replay – payload failed schema validation'
    );
    return { replayed: false, newJobId: null, queueName: originalQueue, reason: 'invalid_payload' };
  }

  const replayJobId = `dlq-replay:${cleanId}`;
  if (typeof targetQueue.getJob === 'function') {
    const existingReplay = await targetQueue.getJob(replayJobId);
    if (existingReplay) {
      logger.warn({ dlqJobId: cleanId, originalQueue, replayJobId }, '[DLQ] Duplicate replay blocked (jobId already exists)');
      return { replayed: false, newJobId: null, queueName: originalQueue, reason: 'already_replayed' };
    }
  }

  const newJob = await targetQueue.add(originalJobName, data, {
    jobId: replayJobId
  });

  logger.info(
    { dlqJobId: cleanId, originalQueue, originalJobName, newJobId: newJob.id },
    '[DLQ] Job replayed onto original queue'
  );

  // Best-effort DLQ record cleanup; deterministic replayJobId prevents duplicate execution if cleanup fails
  if (typeof dlqJob.updateData === 'function') {
    await dlqJob
      .updateData({
        ...dlqJob.data,
        replayedAt: new Date().toISOString(),
        replayedJobId: String(newJob.id)
      })
      .catch(() => {});
  }
  await dlqJob.remove().catch((err) => {
    logger.error(
      { err, dlqJobId: cleanId, newJobId: newJob.id },
      '[DLQ] Re-enqueued job but failed to remove DLQ entry; idempotent jobId prevents duplicate replay'
    );
  });

  return {
    replayed: true,
    newJobId: String(newJob.id),
    queueName: originalQueue
  };
};

module.exports = {
  ALLOWED_JOB_NAMES,
  validateReplayPayload,
  routeToDlq,
  listDeadLetterJobs,
  replayDeadLetterJob
};
