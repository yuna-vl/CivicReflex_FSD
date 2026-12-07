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
 *   duplicateDetectionQueue, slaQueue, notificationsQueue, deadLetterQueue
 *
 * Producers:
 *   enqueueDuplicateCheck(reportId, opts?)
 *   enqueueNotification(payload, opts?)
 *
 * DLQ helpers:
 *   routeToDlq(job, error)
 *   listDeadLetterJobs(limit?)
 *   replayDeadLetterJob(dlqJobId)
 */

const {
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue,
  deadLetterQueue
} = require('./queueDefinitions');

const {
  enqueueDuplicateCheck,
  enqueueNotification
} = require('./producers');

const {
  routeToDlq,
  listDeadLetterJobs,
  replayDeadLetterJob
} = require('./deadLetter');

module.exports = {
  // ── Queues ────────────────────────────────────────────────────────────────
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue,
  deadLetterQueue,

  // ── Producers ─────────────────────────────────────────────────────────────
  enqueueDuplicateCheck,
  enqueueNotification,

  // ── Dead-letter helpers ───────────────────────────────────────────────────
  routeToDlq,
  listDeadLetterJobs,
  replayDeadLetterJob
};
