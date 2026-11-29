/**
 * src/queues/queueDefinitions.js
 *
 * Purpose:
 * Defines every BullMQ Queue instance in one place and exports them.
 * Only this file and index.js should ever be imported by other modules.
 *
 * Queue names                  Description
 * ───────────────────────────  ─────────────────────────────────────────────
 * classification               AI/rules-based classification of a new report
 * duplicate-detection          Find near-duplicate reports in the same ward
 * sla                          Scheduled SLA breach check / reminder
 * notifications                Outbound notifications (email, push, SMS stub)
 * dead-letter                  Receives jobs that exhausted all retry attempts
 */

const { Queue } = require('bullmq');
const { redisConnection } = require('./redisConnection');

// ─── Default job options (applied to all queues except dead-letter) ──────────
const DEFAULT_JOB_OPTIONS = {
  attempts: 5,
  backoff: {
    type: 'exponential',
    delay: 2000 // first retry after 2 s; subsequent: 4 s, 8 s, 16 s, 32 s
  },
  // Remove completed jobs older than 24 h or when count exceeds 1 000
  removeOnComplete: {
    age: 24 * 60 * 60, // seconds
    count: 1000
  },
  // Keep failed jobs for post-mortem analysis (DLQ worker will re-route them)
  removeOnFail: false
};

// ─── Shared queue configuration ───────────────────────────────────────────────
const QUEUE_CONFIG = {
  connection: redisConnection,
  defaultJobOptions: DEFAULT_JOB_OPTIONS
};

// ─── Queue instances ──────────────────────────────────────────────────────────

/** Processes newly submitted reports: assigns category, severity, ward tagging */
const classificationQueue = new Queue('classification', QUEUE_CONFIG);

/** Checks whether an incoming report duplicates an existing open one */
const duplicateDetectionQueue = new Queue('duplicate-detection', QUEUE_CONFIG);

/** Scheduled checks for SLA breaches; jobs can be delayed */
const slaQueue = new Queue('sla', QUEUE_CONFIG);

/** Outbound notifications – email / push / SMS stubs */
const notificationsQueue = new Queue('notifications', QUEUE_CONFIG);

/**
 * Dead-letter queue – jobs that exhausted all retry attempts are copied here.
 * No default job options: DLQ jobs are managed manually / by an operator.
 */
const deadLetterQueue = new Queue('dead-letter', {
  connection: redisConnection
});

module.exports = {
  classificationQueue,
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue,
  deadLetterQueue
};
