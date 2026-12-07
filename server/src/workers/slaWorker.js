/**
 * src/workers/slaWorker.js
 *
 * Purpose:
 * BullMQ Worker & single-scheduler registration for the `sla` queue.
 * Executes real SLA sweeps via sla.service.js (batched, atomic, idempotent).
 * Does not send real notifications or emails in Phase 1.
 */

const { Worker } = require('bullmq');
const { redisConnection } = require('../queues/redisConnection');
const { slaQueue } = require('../queues/queueDefinitions');
const deadLetter = require('../queues/deadLetter');
const { runSlaSweep } = require('../modules/sla/sla.service');
const { acquireLease, renewLease, releaseLease } = require('../modules/workers/distributedLock.model');
const env = require('../config/env');
const logger = require('../config/logger');

const SLA_SCHEDULER_ID = 'sla-periodic-sweep';
const SLA_LEASE_TTL_MS = 5 * 60 * 1000;
const SLA_LEASE_RENEWAL_INTERVAL_MS = 60 * 1000;

let workerShuttingDown = false;

const markSlaWorkerShuttingDown = () => {
  workerShuttingDown = true;
};

const resetSlaWorkerShutdownForTest = () => {
  workerShuttingDown = false;
};

/**
 * Processes an SLA sweep job (`sla-sweep`).
 * Uses a MongoDB-backed distributed lease with periodic renewal so multiple
 * worker instances cannot run overlapping scheduled sweeps simultaneously,
 * and an old worker aborts if it loses lease ownership.
 */
const processSlaJob = async (job, options = {}) => {
  const leaseTtlMs = options.leaseTtlMs || SLA_LEASE_TTL_MS;
  const renewalIntervalMs = options.renewalIntervalMs || SLA_LEASE_RENEWAL_INTERVAL_MS;
  const sweepRunner = options.runSlaSweep || runSlaSweep;
  const holderId = options.holderId || `sla-worker-${process.pid}-${job?.id || Date.now()}`;

  if (workerShuttingDown) {
    return { status: 'skipped_shutting_down', ticketsScanned: 0 };
  }

  const acquired = await acquireLease(SLA_SCHEDULER_ID, holderId, leaseTtlMs);

  if (!acquired) {
    logger.info({ jobId: job?.id }, '[SLA Worker] Another instance holds active sweep lease — skipping');
    return { status: 'skipped_lease_held', ticketsScanned: 0 };
  }

  let leaseOwned = true;
  let renewalInFlight = false;
  const renewalTimer = setInterval(async () => {
    if (!leaseOwned || workerShuttingDown || renewalInFlight) return;
    renewalInFlight = true;
    try {
      const renewed = await renewLease(SLA_SCHEDULER_ID, holderId, leaseTtlMs);
      if (!renewed) {
        leaseOwned = false;
        logger.error(
          { jobId: job?.id, holderId },
          '[SLA Worker] Lost distributed sweep lease ownership — aborting further sweep work'
        );
      }
    } catch (err) {
      leaseOwned = false;
      logger.error(
        { err, jobId: job?.id, holderId },
        '[SLA Worker] Lease renewal failed — aborting further sweep work'
      );
    } finally {
      renewalInFlight = false;
    }
  }, renewalIntervalMs);
  if (renewalTimer.unref) renewalTimer.unref();

  const jobLogger = logger.child({
    queue: 'sla',
    jobId: job?.id,
    jobName: job?.name,
    attempt: (job?.attemptsMade ?? 0) + 1
  });

  jobLogger.info('Processing SLA sweep job');
  try {
    const result = await sweepRunner({
      dryRun: job?.data?.dryRun !== undefined ? Boolean(job.data.dryRun) : env.slaDryRun,
      shouldContinue: () => leaseOwned && !workerShuttingDown
    });

    jobLogger.info(
      {
        runId: result.runId,
        mode: result.mode,
        ticketsScanned: result.ticketsScanned,
        warningsGenerated: result.warningsGenerated,
        breachesGenerated: result.breachesGenerated,
        adminEscalationsGenerated: result.adminEscalationsGenerated,
        unassignedEscalationsGenerated: result.unassignedEscalationsGenerated,
        abortedLeaseLost: Boolean(result.abortedLeaseLost)
      },
      'SLA sweep job completed'
    );

    return result;
  } finally {
    clearInterval(renewalTimer);
    await releaseLease(SLA_SCHEDULER_ID, holderId).catch(() => {});
  }
};

/**
 * Registers the single repeatable SLA sweep scheduler in BullMQ.
 * Only activates when SLA_MONITORING_ENABLED=true.
 */
const registerSlaScheduler = async () => {
  if (!env.slaMonitoringEnabled) {
    logger.info('[SLA Scheduler] SLA_MONITORING_ENABLED is false — scheduler not activated');
    return null;
  }

  const scheduler = await slaQueue.upsertJobScheduler(
    SLA_SCHEDULER_ID,
    { every: env.slaSweepIntervalMs },
    {
      name: 'sla-sweep',
      data: { dryRun: env.slaDryRun }
    }
  );

  logger.info(
    { schedulerId: SLA_SCHEDULER_ID, everyMs: env.slaSweepIntervalMs, dryRun: env.slaDryRun },
    '[SLA Scheduler] Single repeatable SLA sweep registered'
  );
  return scheduler;
};

/**
 * Creates and returns the SLA Worker instance.
 */
const createSlaWorker = (concurrency = 5) => {
  const worker = new Worker('sla', processSlaJob, {
    connection: redisConnection,
    concurrency
  });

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
      await deadLetter.routeToDlq(job, error);
    }
  });

  worker.on('closing', () => {
    workerShuttingDown = true;
  });

  worker.on('error', (err) => {
    logger.error({ queue: 'sla', err }, 'Worker error');
  });

  return worker;
};

module.exports = {
  SLA_SCHEDULER_ID,
  SLA_LEASE_TTL_MS,
  SLA_LEASE_RENEWAL_INTERVAL_MS,
  processSlaJob,
  registerSlaScheduler,
  createSlaWorker,
  markSlaWorkerShuttingDown,
  resetSlaWorkerShutdownForTest
};
