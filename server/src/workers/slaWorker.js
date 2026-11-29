/**
 * src/workers/slaWorker.js
 *
 * Purpose:
 * BullMQ Worker that processes jobs from the `sla` queue.
 * Each job carries a { reportId } payload and may be delayed (the delay is
 * set by enqueueSlaCheck() to fire at the expected SLA breach time).
 *
 * When a job fires, the worker checks whether the report has been resolved
 * before its SLA deadline, and escalates if not.
 *
 * Current state: PLACEHOLDER – logs the job and returns.
 * Real escalation logic will be added in feature/sla-escalation.
 *
 * Dead-letter routing:
 * Exhausted jobs are routed to the dead-letter queue via routeToDlq().
 */

const { Worker } = require('bullmq');
const { redisConnection } = require('../queues/redisConnection');
const { routeToDlq } = require('../queues/deadLetter');
const logger = require('../config/logger');

/**
 * Creates and returns the SLA Worker instance.
 *
 * @param {number} [concurrency=5]
 * @returns {import('bullmq').Worker}
 */
const createSlaWorker = (concurrency = 5) => {
  const worker = new Worker(
    'sla',
    async (job) => {
      const jobLogger = logger.child({
        queue: 'sla',
        jobId: job.id,
        jobName: job.name,
        reportId: job.data?.reportId,
        attempt: job.attemptsMade + 1
      });

      jobLogger.info('Processing SLA check job');

      // ── TODO (feature/sla-escalation) ────────────────────────────────────
      // 1. Fetch Report by job.data.reportId from MongoDB
      // 2. Check report.status – if already resolved, return early
      // 3. Compare report.slaTargetDate with new Date()
      // 4. If SLA is breached:
      //    a. Update report.status = 'Escalated'
      //    b. Notify assigned officer / authority via enqueueNotification()
      //    c. Log escalation event in report.actionsTaken
      // 5. Optionally re-schedule a follow-up SLA check
      // ─────────────────────────────────────────────────────────────────────

      jobLogger.info(
        { reportId: job.data?.reportId },
        'SLA check placeholder – job processed successfully'
      );
    },
    {
      connection: redisConnection,
      concurrency
    }
  );

  worker.on('completed', (job) => {
    logger.debug(
      { queue: 'sla', jobId: job.id, reportId: job.data?.reportId },
      'Job completed'
    );
  });

  worker.on('failed', async (job, error) => {
    const isExhausted = job.attemptsMade >= (job.opts?.attempts ?? 1);
    logger.error(
      {
        queue: 'sla',
        jobId: job.id,
        reportId: job.data?.reportId,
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
    logger.error({ queue: 'sla', err }, 'Worker error');
  });

  return worker;
};

module.exports = { createSlaWorker };
