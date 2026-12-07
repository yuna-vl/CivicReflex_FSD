/**
 * src/modules/notifications/notification.model.js
 *
 * Purpose:
 * Private per-user in-app notifications (e.g., when a citizen's ticket is resolved
 * and awaits Confirm Resolution or Reopen action).
 */

const mongoose = require('mongoose');

const notificationSchema = new mongoose.Schema(
  {
    recipientId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true
    },
    type: {
      type: String,
      enum: [
        'report_submitted',
        'report_verified',
        'report_rejected',
        'ticket_assigned',
        'status_change',
        'clarification_requested',
        'clarification_received',
        'ticket_resolved',
        'ticket_reopened',
        'sla_warning',
        'sla_breached',
        'sla_escalation',
        'assignment_timeout',
        'duplicate_merged',
        'duplicate_unmerged',
        'system'
      ],
      default: 'ticket_resolved'
    },
    title: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180
    },
    message: {
      type: String,
      required: true,
      trim: true,
      maxlength: 500
    },
    ticketNumber: {
      type: String,
      trim: true,
      uppercase: true
    },
    reportId: {
      type: String,
      trim: true
    },
    actions: {
      type: [String],
      default: []
    },
    metadata: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },
    emailDelivery: {
      status: {
        type: String,
        enum: ['not_applicable', 'queued', 'sent', 'failed', 'skipped'],
        default: 'not_applicable'
      },
      attempts: { type: Number, default: 0 },
      lastError: { type: String, default: null },
      sentAt: { type: Date, default: null }
    },
    read: {
      type: Boolean,
      default: false
    },
    readAt: {
      type: Date,
      default: null
    },
    eventKey: {
      type: String,
      required: true,
      trim: true
    }
  },
  {
    timestamps: true
  }
);

// Prevent duplicate notifications for the same event & recipient
notificationSchema.index({ recipientId: 1, eventKey: 1 }, { unique: true });
notificationSchema.index({ recipientId: 1, read: 1, createdAt: -1 });

notificationSchema.set('toJSON', {
  transform: (doc, ret) => {
    ret.id = ret._id.toString();
    delete ret.__v;
    return ret;
  }
});

module.exports = mongoose.model('Notification', notificationSchema);
