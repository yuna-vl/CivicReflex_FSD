/**
 * src/modules/notifications/outbox.service.js
 *
 * Transactional Outbox helper & background processor.
 * - enqueueOutboxEventInSession(session, ...) writes inside an active MongoDB transaction.
 * - processPendingOutboxEvents(...) leases events atomically so multiple workers
 *   cannot process the same record concurrently, retries with exponential backoff,
 *   and routes permanently exhausted events to BullMQ DLQ.
 */

const crypto = require('crypto');
const NotificationOutbox = require('./notificationOutbox.model');
const { dispatchNotificationEvent } = require('./notifications.service');
const deadLetter = require('../../queues/deadLetter');
const env = require('../../config/env');
const logger = require('../../config/logger');

const STALE_LEASE_MS = 5 * 60 * 1000;

const buildOutboxDoc = ({ eventType, ticket = null, report = null, extra = {}, idempotencyKey }) => {
  const cleanKey =
    idempotencyKey ||
    extra?.eventKeyPrefix ||
    `${eventType}:${ticket?.ticketNumber || report?.reportNumber || report?.reportId || 'unknown'}:${Date.now()}`;
  const eventId = `OUT-${crypto.createHash('sha256').update(cleanKey).digest('hex').slice(0, 16)}`;

  return {
    eventId,
    idempotencyKey: cleanKey,
    eventType,
    payload: {
      eventType,
      ticket,
      report,
      extra: {
        ...extra,
        eventKeyPrefix: extra?.eventKeyPrefix || cleanKey
      }
    },
    status: 'pending',
    attempts: 0,
    maxAttempts: 5,
    nextRetryAt: new Date()
  };
};

/**
 * Writes an outbox record inside an active Mongoose ClientSession transaction.
 * Uses upsert on idempotencyKey to remain safe under transaction retries.
 */
const enqueueOutboxEventInSession = async (session, params) => {
  const doc = buildOutboxDoc(params);
  return NotificationOutbox.findOneAndUpdate(
    { idempotencyKey: doc.idempotencyKey },
    { $setOnInsert: doc },
    { upsert: true, new: true, setDefaultsOnInsert: true, session }
  );
};

/**
 * Leases and processes pending/retryable outbox events atomically.
 */
const processPendingOutboxEvents = async ({
  batchSize = 25,
  workerId = `outbox-worker-${process.pid}`,
  dispatcher = dispatchNotificationEvent
} = {}) => {
  const stats = {
    scanned: 0,
    dispatched: 0,
    retried: 0,
    dlqRouted: 0
  };

  for (let i = 0; i < batchSize; i += 1) {
    const now = new Date();
    const staleThreshold = new Date(now.getTime() - STALE_LEASE_MS);

    const leased = await NotificationOutbox.findOneAndUpdate(
      {
        $or: [
          {
            status: 'pending',
            nextRetryAt: { $lte: now }
          },
          {
            status: 'failed',
            nextRetryAt: { $lte: now },
            $expr: { $lt: ['$attempts', '$maxAttempts'] }
          },
          {
            status: 'processing',
            lockedAt: { $lte: staleThreshold }
          }
        ]
      },
      {
        $set: {
          status: 'processing',
          lockedAt: now,
          lockedBy: workerId
        }
      },
      {
        sort: { nextRetryAt: 1, createdAt: 1 },
        new: true
      }
    );

    if (!leased) break;
    stats.scanned += 1;

    try {
      await dispatcher(leased.payload);

      await NotificationOutbox.updateOne(
        { _id: leased._id },
        {
          $set: {
            status: 'dispatched',
            dispatchedAt: new Date(),
            lockedAt: null,
            lockedBy: null,
            lastError: null
          },
          $inc: { attempts: 1 }
        }
      );
      stats.dispatched += 1;
    } catch (err) {
      const nextAttempts = (leased.attempts || 0) + 1;
      const exhausted = nextAttempts >= (leased.maxAttempts || 5);
      const backoffMs = Math.min(60 * 60 * 1000, 1000 * Math.pow(2, nextAttempts));

      await NotificationOutbox.updateOne(
        { _id: leased._id },
        {
          $set: {
            status: 'failed',
            attempts: nextAttempts,
            nextRetryAt: exhausted ? null : new Date(Date.now() + backoffMs),
            lockedAt: null,
            lockedBy: null,
            lastError: err?.message || 'Outbox dispatch error'
          }
        }
      );

      if (exhausted) {
        stats.dlqRouted += 1;
        try {
          await deadLetter.routeToDlq(
            {
              id: leased.eventId,
              name: leased.eventType,
              queueName: 'notifications-outbox',
              attemptsMade: nextAttempts,
              data: {
                eventId: leased.eventId,
                eventType: leased.eventType,
                idempotencyKey: leased.idempotencyKey
              }
            },
            err
          );
        } catch (dlqErr) {
          logger.error({ err: dlqErr, eventId: leased.eventId }, '[Outbox] DLQ routing failed');
        }
      } else {
        stats.retried += 1;
      }
    }
  }

  return stats;
};

/**
 * Single post-commit delivery helper for all transactional outbox events.
 * - If env.outboxProcessorEnabled is true, defers delivery to the background outbox processor.
 * - Otherwise, atomically leases the pending outbox record and dispatches it once,
 *   eliminating duplicate dispatch paths while preserving crash recovery.
 */
const deliverOutboxEventPostCommit = async (idempotencyKey, { dispatcher = dispatchNotificationEvent } = {}) => {
  if (!idempotencyKey || env.outboxProcessorEnabled) {
    return { status: 'deferred' };
  }

  const now = new Date();
  const leased = await NotificationOutbox.findOneAndUpdate(
    { idempotencyKey, status: 'pending' },
    {
      $set: {
        status: 'processing',
        lockedAt: now,
        lockedBy: `inline-post-commit-${process.pid}`
      }
    },
    { new: true }
  );

  if (!leased) {
    return { status: 'already_claimed' };
  }

  try {
    await dispatcher(leased.payload);
    await NotificationOutbox.updateOne(
      { _id: leased._id },
      {
        $set: {
          status: 'dispatched',
          dispatchedAt: new Date(),
          lockedAt: null,
          lockedBy: null,
          lastError: null
        },
        $inc: { attempts: 1 }
      }
    );
    return { status: 'dispatched' };
  } catch (err) {
    const nextAttempts = (leased.attempts || 0) + 1;
    const exhausted = nextAttempts >= (leased.maxAttempts || 5);
    const backoffMs = Math.min(60 * 60 * 1000, 1000 * Math.pow(2, nextAttempts));

    await NotificationOutbox.updateOne(
      { _id: leased._id },
      {
        $set: {
          status: 'failed',
          attempts: nextAttempts,
          nextRetryAt: exhausted ? null : new Date(Date.now() + backoffMs),
          lockedAt: null,
          lockedBy: null,
          lastError: err?.message || 'Post-commit outbox dispatch error'
        }
      }
    );
    logger.error({ err, idempotencyKey }, '[Outbox] Non-blocking post-commit dispatch failed');
    return { status: 'failed', error: err?.message };
  }
};

module.exports = {
  enqueueOutboxEventInSession,
  processPendingOutboxEvents,
  deliverOutboxEventPostCommit
};
