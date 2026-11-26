/**
 * src/workers/duplicateDetectionWorker.js
 *
 * Purpose:
 * BullMQ Worker that processes jobs from the `duplicate-detection` queue.
 * Each job carries a { reportId } payload. The worker checks whether the
 * incoming report is a near-duplicate of an existing open report in the same
 * ward/category.
 *
 * Current state: PLACEHOLDER – logs the job and returns.
 * Real deduplication logic will be added in feature/duplicate-detection.
 *
 * Dead-letter routing:
 * When a job exhausts all retry attempts the `failed` event fires and the job
 * is copied to the dead-letter queue by routeToDlq().
 */

const { Worker } = require('bullmq');
const { redisConnection } = require('../queues/redisConnection');
const { routeToDlq } = require('../queues/deadLetter');
const logger = require('../config/logger');

/**
 * Creates and returns the duplicate-detection Worker instance.
 *
 * @param {number} [concurrency=3]
 * @returns {import('bullmq').Worker}
 */
const createDuplicateDetectionWorker = (concurrency = 3) => {
  const worker = new Worker(
    'duplicate-detection',
    async (job) => {
      const jobLogger = logger.child({
        queue: 'duplicate-detection',
        jobId: job.id,
        jobName: job.name,
        reportId: job.data?.reportId,
        attempt: job.attemptsMade + 1
      });

      jobLogger.info('Processing duplicate-detection job');

      // ── TODO (feature/duplicate-detection) ───────────────────────────────
      // 1. Fetch Report by job.data.reportId from MongoDB
      // 2. Query open reports in same ward + category within last N days
      // 3. Run text similarity (cosine / Levenshtein) against existing titles
      // 4. If similarity > threshold, update report.status = 'Duplicate'
      //    and link to the canonical report ID
      // 5. Otherwise, proceed – no action needed
      // ─────────────────────────────────────────────────────────────────────

      jobLogger.info(
        { reportId: job.data?.reportId },
        'Duplicate-detection placeholder – job processed successfully'
      );
    },
    {
      connection: redisConnection,
      concurrency
    }
  );

  worker.on('completed', (job) => {
    logger.debug(
      { queue: 'duplicate-detection', jobId: job.id, reportId: job.data?.reportId },
      'Job completed'
    );
  });

  worker.on('failed', async (job, error) => {
    const isExhausted = job.attemptsMade >= (job.opts?.attempts ?? 1);
    logger.error(
      {
        queue: 'duplicate-detection',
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
    logger.error({ queue: 'duplicate-detection', err }, 'Worker error');
  });

  return worker;
};

module.exports = { createDuplicateDetectionWorker };
