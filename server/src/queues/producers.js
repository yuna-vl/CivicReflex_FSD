/**
 * src/queues/producers.js
 *
 * Purpose:
 * Provides typed producer helper functions for adding jobs to each queue.
 * Callers pass only small, ID-based payloads – never whole Mongoose documents.
 * This keeps queue memory usage low and avoids serialisation issues.
 *
 * API
 * ───
 *   enqueueClassification(reportId, opts?)
 *   enqueueDuplicateCheck(reportId, opts?)
 *   enqueueSlaCheck(reportId, delayMs, opts?)
 *   enqueueNotification(payload, opts?)
 *
 * @param {string}  reportId   The human-readable report ID (e.g. "REP-2026-1001")
 * @param {number}  delayMs    Milliseconds to delay SLA job execution
 * @param {Object}  payload    Notification payload (must include at least `type`)
 * @param {Object}  [opts]     Optional BullMQ JobsOptions overrides
 * @param {string}  [opts.jobId] Deterministic job ID for idempotency
 */

const {
  classificationQueue,
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue
} = require('./queueDefinitions');

// ─── Classification ───────────────────────────────────────────────────────────

/**
 * Enqueue a classification job for a freshly submitted report.
 *
 * @param {string} reportId - Unique report identifier (e.g. "REP-2026-1001")
 * @param {Object} [opts]   - Optional BullMQ JobsOptions overrides
 * @returns {Promise<import('bullmq').Job>}
 */
const enqueueClassification = (reportId, opts = {}) => {
  const { jobId = `classify:${reportId}`, ...rest } = opts;
  return classificationQueue.add(
    'classify-report',
    { reportId },
    { jobId, ...rest }
  );
};

// ─── Duplicate detection ──────────────────────────────────────────────────────

/**
 * Enqueue a duplicate-detection check for a report.
 *
 * @param {string} reportId
 * @param {Object} [opts]
 * @returns {Promise<import('bullmq').Job>}
 */
const enqueueDuplicateCheck = (reportId, opts = {}) => {
  const { jobId = `dupcheck:${reportId}`, ...rest } = opts;
  return duplicateDetectionQueue.add(
    'check-duplicate',
    { reportId },
    { jobId, ...rest }
  );
};

// ─── SLA check ────────────────────────────────────────────────────────────────

/**
 * Enqueue a delayed SLA breach check for a report.
 *
 * @param {string} reportId
 * @param {number} delayMs  - Milliseconds from now when the check should fire
 * @param {Object} [opts]
 * @returns {Promise<import('bullmq').Job>}
 */
const enqueueSlaCheck = (reportId, delayMs = 0, opts = {}) => {
  const { jobId = `sla:${reportId}`, ...rest } = opts;
  return slaQueue.add(
    'check-sla',
    { reportId },
    { delay: delayMs, jobId, ...rest }
  );
};

// ─── Notifications ────────────────────────────────────────────────────────────

/**
 * Enqueue a notification job.
 *
 * @param {Object} payload          - Notification data
 * @param {string} payload.type     - 'email' | 'push' | 'sms' | etc.
 * @param {string} [payload.userId] - Recipient user ID (optional, anonymous ok)
 * @param {Object} [opts]
 * @returns {Promise<import('bullmq').Job>}
 */
const enqueueNotification = (payload, opts = {}) => {
  if (!payload || !payload.type) {
    throw new Error('enqueueNotification: payload.type is required');
  }
  const { jobId, ...rest } = opts;
  const jobOptions = jobId ? { jobId, ...rest } : rest;
  return notificationsQueue.add('send-notification', payload, jobOptions);
};

module.exports = {
  enqueueClassification,
  enqueueDuplicateCheck,
  enqueueSlaCheck,
  enqueueNotification
};
