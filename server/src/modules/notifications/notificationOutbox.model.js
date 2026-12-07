/**
 * src/modules/notifications/notificationOutbox.model.js
 *
 * Transactional Outbox for durable notification event dispatch.
 * Written inside the same MongoDB ACID transaction as the business mutation
 * (SLA escalation, duplicate merge/unmerge, etc.) so process crashes
 * between DB commit and async dispatch never lose notifications.
 */

const mongoose = require('mongoose');

const notificationOutboxSchema = new mongoose.Schema(
  {
    eventId: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    idempotencyKey: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    eventType: {
      type: String,
      required: true,
      trim: true
    },
    payload: {
      type: mongoose.Schema.Types.Mixed,
      required: true
    },
    status: {
      type: String,
      enum: ['pending', 'processing', 'dispatched', 'failed'],
      default: 'pending'
    },
    attempts: {
      type: Number,
      default: 0
    },
    maxAttempts: {
      type: Number,
      default: 5
    },
    nextRetryAt: {
      type: Date,
      default: Date.now
    },
    lockedAt: {
      type: Date,
      default: null
    },
    lockedBy: {
      type: String,
      default: null
    },
    lastError: {
      type: String,
      default: null
    },
    dispatchedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

notificationOutboxSchema.index({ status: 1, nextRetryAt: 1, createdAt: 1 });
notificationOutboxSchema.index({ eventType: 1, status: 1 });

module.exports = mongoose.model('NotificationOutbox', notificationOutboxSchema);
