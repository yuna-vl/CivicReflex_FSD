/**
 * src/notifications/index.js
 *
 * Public entry point for the notifications module.
 * Re-exports the centralized Phase 2 notification service and provides
 * queue-backed convenience helpers.
 */

const { enqueueNotification } = require('../queues');
const notificationsService = require('../modules/notifications/notifications.service');

const notifyReportReceived = (params) =>
  enqueueNotification({
    type: 'report_submitted',
    templateId: 'report-received',
    ...params
  });

const notifyStatusChange = (params) =>
  enqueueNotification({
    type: 'status_change',
    templateId: 'status-change',
    ...params
  });

const notifyTicketAssigned = (params) =>
  enqueueNotification({
    type: 'ticket_assigned',
    templateId: 'ticket-assigned',
    ...params
  });

const notifySlaBreach = (params) =>
  enqueueNotification({
    type: 'sla_breached',
    templateId: 'sla-breached',
    ...params
  });

module.exports = {
  ...notificationsService,
  notifyReportReceived,
  notifyStatusChange,
  notifyTicketAssigned,
  notifySlaBreach
};
