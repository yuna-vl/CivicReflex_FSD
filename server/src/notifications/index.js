/**
 * src/notifications/index.js
 *
 * Purpose:
 * Public entry point for the notifications module.
 * Provides high-level helper functions that other services use to trigger
 * notifications without coupling them to the queue internals.
 *
 * Current state: PLACEHOLDER – functions enqueue jobs only.
 * Channel dispatch (email, push, SMS, in-app) lives in feature/notifications.
 *
 * Usage:
 *   const { notifyReportReceived } = require('../notifications');
 *   await notifyReportReceived({ reportId, userId });
 */

const { enqueueNotification } = require('../queues');

// ── Convenience notification helpers ──────────────────────────────────────────

/**
 * Notify a citizen that their report was received and is under review.
 *
 * @param {{ reportId: string, userId?: string, recipientEmail?: string }} params
 */
const notifyReportReceived = (params) =>
  enqueueNotification({
    type: 'email',
    templateId: 'report-received',
    ...params
  });

/**
 * Notify a citizen / officer that a report's status has changed.
 *
 * @param {{ reportId: string, newStatus: string, userId?: string, recipientEmail?: string }} params
 */
const notifyStatusChange = (params) =>
  enqueueNotification({
    type: 'in-app',
    templateId: 'status-change',
    ...params
  });

/**
 * Notify an officer that a ticket has been assigned to them.
 *
 * @param {{ ticketNumber: string, officerId: string }} params
 */
const notifyTicketAssigned = (params) =>
  enqueueNotification({
    type: 'push',
    templateId: 'ticket-assigned',
    ...params
  });

/**
 * Notify authority / admin of an SLA breach.
 *
 * @param {{ reportId: string, breachedAt: string }} params
 */
const notifySlaBreach = (params) =>
  enqueueNotification({
    type: 'email',
    templateId: 'sla-breach',
    ...params
  });

module.exports = {
  notifyReportReceived,
  notifyStatusChange,
  notifyTicketAssigned,
  notifySlaBreach
};
