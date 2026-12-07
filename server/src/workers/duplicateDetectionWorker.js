/**
 * src/workers/duplicateDetectionWorker.js
 *
 * Purpose:
 * BullMQ Worker that processes jobs from the `duplicate-detection` queue.
 * Runs deterministic geospatial candidate discovery ONLY (never auto-merges)
 * and is gated behind env.duplicateDetectionEnabled.
 */

const { Worker } = require('bullmq');
const { redisConnection } = require('../queues/redisConnection');
const deadLetter = require('../queues/deadLetter');
const logger = require('../config/logger');
const env = require('../config/env');
const Report = require('../modules/reports/report.model');
const {
  findDuplicateCandidates,
  INELIGIBLE_STATUSES
} = require('../modules/duplicates/duplicates.service');

const processDuplicateDetectionJob = async (job) => {
  const reportId = job?.data?.reportId;
  if (!reportId || typeof reportId !== 'string') {
    throw new Error('Duplicate detection job missing required reportId');
  }

  if (!env.duplicateDetectionEnabled) {
    return { status: 'skipped', reason: 'duplicate_detection_disabled', reportId };
  }

  const report = await Report.findOne({ reportId }).lean();
  if (!report) {
    return { status: 'skipped', reason: 'report_not_found', reportId };
  }

  if (report.isSeed || report.canonicalReportId || INELIGIBLE_STATUSES.includes(report.status)) {
    return { status: 'skipped', reason: 'report_ineligible', reportId };
  }

  // Skip repeated processing of unchanged reports unless forced
  if (
    !job?.data?.force &&
    report.duplicateCheckedAt &&
    report.updatedAt &&
    new Date(report.updatedAt).getTime() <= new Date(report.duplicateCheckedAt).getTime()
  ) {
    return {
      status: 'skipped',
      reason: 'unchanged_since_last_check',
      reportId,
      candidateCount: Array.isArray(report.duplicateCandidateIds) ? report.duplicateCandidateIds.length : 0
    };
  }

  if (
    !report.geo ||
    !Array.isArray(report.geo.coordinates) ||
    report.geo.coordinates.length !== 2
  ) {
    return { status: 'skipped', reason: 'missing_geo_coordinates', reportId };
  }

  const detection = await findDuplicateCandidates({
    longitude: report.geo.coordinates[0],
    latitude: report.geo.coordinates[1],
    category: report.category,
    excludeReportId: report.reportId
  });

  const candidateIds = detection.candidates.map((c) => c.reportId);
  await Report.updateOne(
    { _id: report._id },
    {
      $set: {
        duplicateCheckedAt: new Date(),
        duplicateCandidateIds: candidateIds
      }
    }
  );

  // Never auto-merge; return candidate summary only for authority review
  return {
    status: 'completed',
    reportId,
    candidateCount: candidateIds.length
  };
};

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
      const result = await processDuplicateDetectionJob(job);
      jobLogger.info(
        { reportId: job.data?.reportId, ...result },
        'Duplicate-detection job processed'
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
      await deadLetter.routeToDlq(job, error);
    }
  });

  worker.on('error', (err) => {
    logger.error({ queue: 'duplicate-detection', err }, 'Worker error');
  });

  return worker;
};

module.exports = { createDuplicateDetectionWorker, processDuplicateDetectionJob };
