/**
 * src/workers/classificationWorker.js
 *
 * Purpose:
 * BullMQ Worker that processes jobs from the `classification` queue.
 * Each job carries a { reportId } payload. The worker's responsibility is to
 * classify the report (e.g., assign AI/rules-based category, severity, tags).
 *
 * Current state: PLACEHOLDER – logs the job and returns.
 * Real ML/rules logic will be added in feature/classification-ai.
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
 * Creates and returns the classification Worker instance.
 *
 * @param {number} [concurrency=5] – Number of jobs processed in parallel
 * @returns {import('bullmq').Worker}
 */
const createClassificationWorker = (concurrency = 5) => {
  const worker = new Worker(
    'classification',
    async (job) => {
      const jobLogger = logger.child({
        queue: 'classification',
        jobId: job.id,
        jobName: job.name,
        reportId: job.data?.reportId,
        attempt: job.attemptsMade + 1
      });

      jobLogger.info('Processing classification job');

      // ── TODO (feature/classification-ai) ─────────────────────────────────
      // 1. Fetch the Report document from MongoDB using job.data.reportId
      // 2. Run text classification model / rules engine on title + description
      // 3. Update report.category, report.subcategory, report.severity
      // 4. Trigger duplicate-detection pipeline via enqueueDuplicateCheck()
      // 5. Trigger SLA check via enqueueSlaCheck() with appropriate delayMs
      // ─────────────────────────────────────────────────────────────────────

      jobLogger.info(
        { reportId: job.data?.reportId },
        'Classification placeholder – job processed successfully'
      );
    },
    {
      connection: redisConnection,
      concurrency
    }
  );

  // ── Lifecycle events ──────────────────────────────────────────────────────

  worker.on('completed', (job) => {
    logger.debug(
      { queue: 'classification', jobId: job.id, reportId: job.data?.reportId },
      'Job completed'
    );
  });

  worker.on('failed', async (job, error) => {
    const isExhausted = job.attemptsMade >= (job.opts?.attempts ?? 1);
    logger.error(
      {
        queue: 'classification',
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
    logger.error({ queue: 'classification', err }, 'Worker error');
  });

  return worker;
};

module.exports = { createClassificationWorker };
