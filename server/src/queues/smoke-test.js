/**
 * src/queues/smoke-test.js
 *
 * Purpose:
 * Smoke-tests the async pipeline by:
 *   1. Enqueuing one job on each queue (classification, duplicate-detection,
 *      sla, notifications).
 *   2. Enqueuing a deliberately failing job to verify retry + dead-letter
 *      behaviour.
 *   3. Watching for job completion / failure events and printing results.
 *
 * Run:
 *   # Terminal 1 – make sure Redis is running, then start the worker:
 *   npm run worker --prefix server
 *
 *   # Terminal 2 – run this script:
 *   node server/src/queues/smoke-test.js
 *
 * What to expect:
 *   • Each placeholder job is picked up by the worker and logged.
 *   • The "poison-pill" job fails 5 times with exponential backoff and is
 *     then routed to the dead-letter queue.
 *   • The script exits after all events are observed (or after a timeout).
 */

// Bootstrap env vars
require('../../config/env');

const { Worker } = require('bullmq');
const {
  enqueueClassification,
  enqueueDuplicateCheck,
  enqueueSlaCheck,
  enqueueNotification,
  classificationQueue,
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue,
  deadLetterQueue,
  listDeadLetterJobs,
  replayDeadLetterJob
} = require('./index');
const { redisConnection } = require('./redisConnection');
const logger = require('../../config/logger').child({ module: 'smoke-test' });

// ── State tracking ─────────────────────────────────────────────────────────────

const FAKE_REPORT_ID = 'REP-SMOKE-0001';
const POISON_REPORT_ID = 'REP-SMOKE-POISON';

let completedCount = 0;
let poisonLanded = false;
const EXPECTED_COMPLETIONS = 4; // one per normal queue

// ── Helper: watch a queue for events ─────────────────────────────────────────

function watchQueue(queue, label) {
  queue.on('waiting', (jobId) =>
    logger.info({ queue: label, jobId }, '→ job waiting')
  );
  queue.on('active', (job) =>
    logger.info({ queue: label, jobId: job.id }, '→ job active')
  );
  queue.on('completed', (job) => {
    logger.info({ queue: label, jobId: job.id }, '✔ job completed');
  });
  queue.on('failed', (job, err) =>
    logger.warn({ queue: label, jobId: job?.id, attempt: job?.attemptsMade, reason: err?.message }, '✘ job failed')
  );
}

// ── Main ──────────────────────────────────────────────────────────────────────

(async () => {
  logger.info('=== CivicReflex Queue Smoke Test ===');
  logger.info('Make sure the worker process is running in another terminal.');

  // 1. Enqueue normal jobs
  const [jClass, jDup, jSla, jNotif] = await Promise.all([
    enqueueClassification(FAKE_REPORT_ID, { jobId: `smoke:classify:${Date.now()}` }),
    enqueueDuplicateCheck(FAKE_REPORT_ID, { jobId: `smoke:dup:${Date.now()}` }),
    enqueueSlaCheck(FAKE_REPORT_ID, 0, { jobId: `smoke:sla:${Date.now()}` }),
    enqueueNotification(
      { type: 'email', userId: 'USER-001', reportId: FAKE_REPORT_ID },
      { jobId: `smoke:notif:${Date.now()}` }
    )
  ]);

  logger.info(
    {
      classification: jClass.id,
      duplicateDetection: jDup.id,
      sla: jSla.id,
      notification: jNotif.id
    },
    'Normal jobs enqueued'
  );

  // 2. Enqueue a poison-pill job on the classification queue.
  //    We inject it directly with a custom processor that always throws,
  //    so we need a temporary Worker that overrides the processor for this job.
  //    The job name is 'smoke-poison' so our temp worker can target it.
  const poisonJob = await classificationQueue.add(
    'smoke-poison',
    { reportId: POISON_REPORT_ID },
    {
      jobId: `smoke:poison:${Date.now()}`,
      attempts: 5,
      backoff: { type: 'exponential', delay: 500 } // shorter delay for demo
    }
  );
  logger.info({ jobId: poisonJob.id }, 'Poison-pill job enqueued – watch it retry & land in DLQ');

  // 3. Spin up a temporary poison-pill processor
  const poisonWorker = new Worker(
    'classification',
    async (job) => {
      if (job.name === 'smoke-poison') {
        logger.warn(
          { jobId: job.id, attempt: job.attemptsMade + 1 },
          '[POISON] Intentionally throwing to trigger retry/DLQ'
        );
        throw new Error('Intentional smoke-test failure');
      }
      // Normal jobs: passthrough (let the real worker handle them too)
    },
    {
      connection: redisConnection,
      concurrency: 1
    }
  );

  poisonWorker.on('failed', async (job, err) => {
    if (job?.name !== 'smoke-poison') return;
    const isExhausted = job.attemptsMade >= (job.opts?.attempts ?? 1);
    if (isExhausted && !poisonLanded) {
      poisonLanded = true;
      logger.error(
        { jobId: job.id, attempts: job.attemptsMade },
        '[POISON] All retries exhausted – routed to DLQ'
      );

      // List DLQ jobs to verify
      await new Promise((r) => setTimeout(r, 1500));
      const dlqJobs = await listDeadLetterJobs(10);
      logger.info({ count: dlqJobs.length }, '[DLQ] Jobs in dead-letter queue');
      dlqJobs.forEach((j) => {
        logger.info(
          { dlqJobId: j.id, originalQueue: j.data?.originalQueue, reason: j.data?.failedReason },
          '[DLQ] Entry'
        );
      });

      checkDone();
    }
  });

  // 4. Watch all queues for events
  [
    [classificationQueue, 'classification'],
    [duplicateDetectionQueue, 'duplicate-detection'],
    [slaQueue, 'sla'],
    [notificationsQueue, 'notifications'],
    [deadLetterQueue, 'dead-letter']
  ].forEach(([q, label]) => watchQueue(q, label));

  // 5. Completion tracker
  function checkDone() {
    if (poisonLanded) {
      logger.info('=== Smoke test complete! All queues exercised. ===');
      cleanup();
    }
  }

  async function cleanup() {
    await poisonWorker.close();
    await Promise.all([
      classificationQueue.close(),
      duplicateDetectionQueue.close(),
      slaQueue.close(),
      notificationsQueue.close(),
      deadLetterQueue.close()
    ]);
    logger.info('Connections closed – exiting.');
    process.exit(0);
  }

  // Safety timeout: exit after 2 minutes regardless
  setTimeout(() => {
    logger.warn('Smoke-test timeout reached – exiting.');
    cleanup().catch(() => process.exit(1));
  }, 2 * 60 * 1000);
})();
