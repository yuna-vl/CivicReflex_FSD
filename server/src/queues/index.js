/**
 * src/queues/index.js
 *
 * Purpose:
 * Single public entry point for the queues module.
 * All other modules (API routes, services, workers) MUST import from here –
 * never from queueDefinitions.js, producers.js, or deadLetter.js directly.
 *
 * Exports
 * ───────
 * Queues:
 *   classificationQueue, duplicateDetectionQueue, slaQueue,
 *   notificationsQueue, deadLetterQueue
 *
 * Producers:
 *   enqueueClassification(reportId, opts?)
 *   enqueueDuplicateCheck(reportId, opts?)
 *   enqueueSlaCheck(reportId, delayMs, opts?)
 *   enqueueNotification(payload, opts?)
 *
 * DLQ helpers:
 *   routeToDlq(job, error)
 *   listDeadLetterJobs(limit?)
 *   replayDeadLetterJob(dlqJobId)
 */

const {
  classificationQueue,
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue,
  deadLetterQueue
} = require('./queueDefinitions');

const {
  enqueueClassification,
  enqueueDuplicateCheck,
  enqueueSlaCheck,
  enqueueNotification
} = require('./producers');

const {
  routeToDlq,
  listDeadLetterJobs,
  replayDeadLetterJob
} = require('./deadLetter');

module.exports = {
  // ── Queues ────────────────────────────────────────────────────────────────
  classificationQueue,
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue,
  deadLetterQueue,

  // ── Producers ─────────────────────────────────────────────────────────────
  enqueueClassification,
  enqueueDuplicateCheck,
  enqueueSlaCheck,
  enqueueNotification,

  // ── Dead-letter helpers ───────────────────────────────────────────────────
  routeToDlq,
  listDeadLetterJobs,
  replayDeadLetterJob
};
