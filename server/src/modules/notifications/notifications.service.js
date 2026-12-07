const mongoose = require('mongoose');
const Notification = require('./notification.model');
const User = require('../users/user.model');
const Report = require('../reports/report.model');
const env = require('../../config/env');
const { enqueueNotification } = require('../../queues/producers');
const { sendTemplatedEmail } = require('./email.service');

/**
 * Centralized Phase 2 Notification Event Catalog.
 * Maps lifecycle event types to notification category, default title/message builders,
 * target audience roles, and email eligibility.
 */
const NOTIFICATION_CATALOG = {
  report_submitted: {
    type: 'report_submitted',
    category: 'ticketUpdates',
    sendEmail: false,
    title: ({ report }) => `Report ${report?.reportNumber || ''} submitted`,
    message: ({ report }) =>
      `Your civic report ${report?.reportNumber || ''} has been received and queued for verification.`
  },
  report_verified: {
    type: 'report_verified',
    category: 'ticketUpdates',
    sendEmail: true,
    title: ({ ticket, report }) =>
      `Report verified — Ticket ${ticket?.ticketNumber || report?.reportNumber || ''}`,
    message: ({ ticket }) =>
      `Your report was verified and ticket ${ticket?.ticketNumber || ''} has been created.`
  },
  report_rejected: {
    type: 'report_rejected',
    category: 'moderationUpdates',
    sendEmail: true,
    title: ({ report }) => `Report ${report?.reportNumber || ''} not approved`,
    message: ({ report, extra }) =>
      `Your report ${report?.reportNumber || ''} was rejected${extra?.reason ? `: ${extra.reason}` : '.'}`
  },
  ticket_assigned: {
    type: 'ticket_assigned',
    category: 'ticketUpdates',
    sendEmail: true,
    title: ({ ticket }) => `Ticket ${ticket?.ticketNumber || ''} assigned`,
    message: ({ ticket }) =>
      `Ticket ${ticket?.ticketNumber || ''} (${ticket?.category || 'Civic Issue'}) has been assigned for action.`
  },
  status_change: {
    type: 'status_change',
    category: 'ticketUpdates',
    sendEmail: true,
    title: ({ ticket, extra }) =>
      `Ticket ${ticket?.ticketNumber || ''} is now ${extra?.newStatus || ticket?.status || 'updated'}`,
    message: ({ ticket, extra }) =>
      `Status changed from ${extra?.oldStatus || 'previous'} to ${extra?.newStatus || ticket?.status || 'updated'}.`
  },
  clarification_requested: {
    type: 'clarification_requested',
    category: 'moderationUpdates',
    sendEmail: true,
    title: ({ ticket, report }) =>
      `Clarification requested for ${ticket?.ticketNumber || report?.reportNumber || 'submission'}`,
    message: ({ extra }) =>
      extra?.note || 'A moderator or officer requested additional details on your submission.'
  },
  clarification_received: {
    type: 'clarification_received',
    category: 'moderationUpdates',
    sendEmail: true,
    title: ({ ticket, report }) =>
      `Clarification received for ${ticket?.ticketNumber || report?.reportNumber || 'submission'}`,
    message: ({ ticket, report }) =>
      `The citizen provided clarification for ${ticket?.ticketNumber || report?.reportNumber || 'this submission'}.`
  },
  ticket_resolved: {
    type: 'ticket_resolved',
    category: 'ticketUpdates',
    sendEmail: true,
    title: ({ ticket }) => `Ticket ${ticket?.ticketNumber || ''} resolved`,
    message: ({ ticket }) =>
      `Ticket ${ticket?.ticketNumber || ''} (${ticket?.category || 'Civic Issue'}) has been marked as Resolved. Please confirm or reopen the ticket.`
  },
  ticket_reopened: {
    type: 'ticket_reopened',
    category: 'ticketUpdates',
    sendEmail: true,
    title: ({ ticket }) => `Ticket ${ticket?.ticketNumber || ''} reopened`,
    message: ({ ticket, extra }) =>
      `Ticket ${ticket?.ticketNumber || ''} was reopened${extra?.reason ? `: ${extra.reason}` : '.'}`
  },
  sla_warning: {
    type: 'sla_warning',
    category: 'slaAlerts',
    sendEmail: true,
    title: ({ ticket }) => `SLA Warning (L0): ${ticket?.ticketNumber || ''}`,
    message: ({ ticket }) =>
      `Ticket ${ticket?.ticketNumber || ''} is approaching its SLA deadline.`
  },
  sla_breached: {
    type: 'sla_breached',
    category: 'slaAlerts',
    sendEmail: true,
    title: ({ ticket }) => `SLA Breached (L1): ${ticket?.ticketNumber || ''}`,
    message: ({ ticket }) =>
      `Ticket ${ticket?.ticketNumber || ''} has breached its primary SLA deadline and escalated to L1.`
  },
  sla_escalation: {
    type: 'sla_escalation',
    category: 'slaAlerts',
    sendEmail: true,
    title: ({ ticket }) => `SLA Escalation (L2): ${ticket?.ticketNumber || ''}`,
    message: ({ ticket }) =>
      `Ticket ${ticket?.ticketNumber || ''} has escalated to L2 and requires immediate administrative review.`
  },
  assignment_timeout: {
    type: 'assignment_timeout',
    category: 'slaAlerts',
    sendEmail: true,
    title: ({ ticket }) => `Assignment Timeout: ${ticket?.ticketNumber || ''}`,
    message: ({ ticket }) =>
      `Ticket ${ticket?.ticketNumber || ''} exceeded the assignment SLA without an assigned officer.`
  },
  duplicate_merged: {
    type: 'duplicate_merged',
    category: 'moderationUpdates',
    sendEmail: true,
    title: ({ report, extra }) =>
      `Report ${report?.reportNumber || ''} linked to ${extra?.canonicalReportId || 'canonical report'}`,
    message: ({ report, extra }) =>
      `Report ${report?.reportNumber || ''} was merged as a duplicate of ${extra?.canonicalReportId || 'an existing report'}.`
  },
  duplicate_unmerged: {
    type: 'duplicate_unmerged',
    category: 'moderationUpdates',
    sendEmail: true,
    title: ({ report }) => `Merge reversed for report ${report?.reportNumber || ''}`,
    message: ({ report }) =>
      `The duplicate merge for report ${report?.reportNumber || ''} has been reversed and the report is active again.`
  }
};

const createAppError = (message, statusCode = 400) => {
  const err = new Error(message);
  err.statusCode = statusCode;
  return err;
};

const resolveRecipientObjectId = async (candidateId) => {
  if (!candidateId) return null;
  if (mongoose.Types.ObjectId.isValid(candidateId)) {
    return new mongoose.Types.ObjectId(candidateId);
  }
  const str = String(candidateId).trim();
  if (!str) return null;
  const user = await User.findOne({ userCode: str }).select('_id');
  return user ? user._id : null;
};

/**
 * Resolve eligible User documents from candidate ObjectIds/string IDs/roles,
 * excluding seed users and suspended accounts.
 */
const resolveEligibleUsers = async ({ userIds = [], roles = [], department = null }) => {
  const objectIds = [];
  const customIds = [];

  for (const id of userIds) {
    if (!id) continue;
    const str = String(id).trim();
    if (!str) continue;
    if (mongoose.Types.ObjectId.isValid(str)) {
      objectIds.push(new mongoose.Types.ObjectId(str));
    } else {
      customIds.push(str);
    }
  }

  const orClauses = [];
  if (objectIds.length) orClauses.push({ _id: { $in: objectIds } });
  if (customIds.length) orClauses.push({ userCode: { $in: customIds } });

  if (roles.length) {
    const roleFilter = { role: { $in: roles } };
    if (department && roles.includes('authority')) {
      orClauses.push({ role: 'authority', department });
      if (roles.includes('admin')) {
        orClauses.push({ role: 'admin' });
      }
    } else {
      orClauses.push(roleFilter);
    }
  }

  if (!orClauses.length) return [];

  const users = await User.find({
    $or: orClauses,
    isSeed: { $ne: true },
    accountStatus: { $ne: 'Suspended' }
  }).select('_id userCode name email role department preferredLanguage notificationPreferences isSeed accountStatus');

  // Deduplicate by _id
  const seen = new Set();
  return users.filter((u) => {
    const key = String(u._id);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
};

/**
 * Create an idempotent private in-app notification for one recipient.
 */
const createPrivateNotification = async ({
  recipientId,
  type,
  title,
  message,
  ticketId = null,
  ticketNumber = null,
  actions = [],
  eventKey,
  metadata = {},
  emailDelivery = { status: 'not_applicable' }
}) => {
  const resolvedRecipientId = await resolveRecipientObjectId(recipientId);
  if (!resolvedRecipientId || !eventKey) {
    return null;
  }

  const doc = await Notification.findOneAndUpdate(
    { recipientId: resolvedRecipientId, eventKey },
    {
      $setOnInsert: {
        recipientId: resolvedRecipientId,
        type,
        title,
        message,
        ticketId,
        ticketNumber,
        actions,
        eventKey,
        metadata,
        emailDelivery,
        read: false,
        readAt: null
      }
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

  return doc;
};

/**
 * Determine target recipients for a catalog event without leaking anonymous authorship.
 */
const resolveEventRecipients = async ({ eventType, ticket, report, extra = {} }) => {
  const userIds = [];
  const roles = [];

  if (extra.recipientIds && Array.isArray(extra.recipientIds)) {
    userIds.push(...extra.recipientIds);
  }

  let reporterId =
    ticket?.reporterId || ticket?.createdBy || report?.reporterId || report?.createdBy || null;
  if (!reporterId && ticket?.reportIds?.length) {
    const linkedReport = await Report.findOne({ reportId: { $in: ticket.reportIds } })
      .select('createdBy reporterId')
      .lean();
    reporterId = linkedReport?.reporterId || linkedReport?.createdBy || null;
  }
  const assignedOfficerId = ticket?.assignedOfficerId || null;
  const department = ticket?.department || report?.department || null;

  switch (eventType) {
    case 'report_submitted':
    case 'report_verified':
    case 'report_rejected':
    case 'clarification_requested':
    case 'ticket_resolved':
    case 'duplicate_merged':
    case 'duplicate_unmerged':
      if (reporterId) userIds.push(reporterId);
      break;
    case 'ticket_assigned':
      if (assignedOfficerId) userIds.push(assignedOfficerId);
      if (reporterId) userIds.push(reporterId);
      break;
    case 'status_change':
    case 'ticket_reopened':
      if (reporterId) userIds.push(reporterId);
      if (assignedOfficerId) userIds.push(assignedOfficerId);
      break;
    case 'clarification_received':
      if (assignedOfficerId) userIds.push(assignedOfficerId);
      roles.push('admin');
      break;
    case 'sla_warning':
      if (assignedOfficerId) userIds.push(assignedOfficerId);
      if (department) roles.push('authority');
      break;
    case 'sla_breached':
      if (assignedOfficerId) userIds.push(assignedOfficerId);
      roles.push('authority', 'admin');
      break;
    case 'sla_escalation':
    case 'assignment_timeout':
      if (assignedOfficerId) userIds.push(assignedOfficerId);
      roles.push('authority', 'admin');
      break;
    default:
      break;
  }

  return resolveEligibleUsers({ userIds, roles, department });
};

/**
 * Build safe template/metadata payload (excludes precise coordinates, private officer notes, and anonymous reporter identity).
 */
const buildSafeEventData = ({ eventType, ticket, report, extra = {} }) => {
  const isAnonymous = Boolean(ticket?.isAnonymous || report?.isAnonymous);
  return {
    eventType,
    ticketNumber: ticket?.ticketNumber || null,
    reportNumber: report?.reportNumber || null,
    category: ticket?.category || report?.category || null,
    department: ticket?.department || report?.department || null,
    ward: ticket?.ward || report?.ward || null,
    status: extra?.newStatus || ticket?.status || report?.status || null,
    oldStatus: extra?.oldStatus || null,
    newStatus: extra?.newStatus || null,
    reason: extra?.reason || null,
    note: extra?.publicNote || extra?.note || null,
    isAnonymous
  };
};

/**
 * Centralized Phase 2 dispatcher:
 * 1. Resolves eligible recipients
 * 2. Creates idempotent in-app notifications (respecting inApp preference, never disabled by email=false)
 * 3. Enqueues or delivers email notifications behind feature flags
 */
const dispatchNotificationEvent = async ({ eventType, ticket = null, report = null, extra = {} }) => {
  const spec = NOTIFICATION_CATALOG[eventType];
  if (!spec) {
    throw createAppError(`Unsupported notification event type: ${eventType}`, 400);
  }

  const users = await resolveEventRecipients({ eventType, ticket, report, extra });
  if (!users.length) {
    return { dispatched: 0, notifications: [], emailsQueued: 0, emailsSent: 0 };
  }

  const baseKey =
    extra.eventKeyPrefix ||
    `${eventType}:${ticket?.ticketNumber || report?.reportNumber || ticket?._id || report?._id || Date.now()}`;
  const title = spec.title({ ticket, report, extra }).trim();
  const message = spec.message({ ticket, report, extra }).trim();
  const safeData = buildSafeEventData({ eventType, ticket, report, extra });

  const notifications = [];
  let emailsQueued = 0;
  let emailsSent = 0;

  for (const user of users) {
    const prefs = user.notificationPreferences || {};
    const inAppAllowed = env.inAppNotificationsEnabled && prefs.inApp !== false;
    const categoryAllowed = prefs.categories?.[spec.category] !== false;
    const recipientEventKey = `${baseKey}:${user._id}`;

    let notifDoc = null;
    if (inAppAllowed && categoryAllowed) {
      notifDoc = await createPrivateNotification({
        recipientId: user._id,
        type: spec.type,
        title,
        message,
        ticketId: ticket?._id || null,
        ticketNumber: ticket?.ticketNumber || null,
        eventKey: recipientEventKey,
        metadata: {
          category: spec.category,
          eventType,
          reportNumber: report?.reportNumber || null,
          ward: safeData.ward,
          department: safeData.department
        },
        emailDelivery: {
          status: spec.sendEmail && env.emailNotificationsEnabled ? 'queued' : 'not_applicable'
        }
      });
      if (notifDoc) notifications.push(notifDoc);
    }

    if (spec.sendEmail && env.emailNotificationsEnabled && categoryAllowed) {
      if (env.notificationWorkerEnabled && !extra.deliverInline) {
        try {
          await enqueueNotification(
            {
              type: eventType,
              notificationId: notifDoc ? String(notifDoc._id) : null,
              userId: String(user._id),
              categoryKey: spec.category,
              data: safeData
            },
            { jobId: `notif:${recipientEventKey}` }
          );
          emailsQueued += 1;
        } catch (err) {
          console.error('[notifications] Failed to enqueue email job:', err.message);
        }
      } else {
        try {
          const emailRes = await sendTemplatedEmail({
            user,
            eventType,
            categoryKey: spec.category,
            data: safeData
          });
          if (notifDoc) {
            await Notification.updateOne(
              { _id: notifDoc._id },
              {
                $set: {
                  'emailDelivery.status': emailRes.status === 'sent' ? 'sent' : 'skipped',
                  'emailDelivery.sentAt': emailRes.status === 'sent' ? new Date() : null,
                  'emailDelivery.lastError': emailRes.reason || null
                },
                $inc: { 'emailDelivery.attempts': emailRes.status === 'sent' ? 1 : 0 }
              }
            );
          }
          if (emailRes.status === 'sent') emailsSent += 1;
        } catch (err) {
          console.error('[notifications] Inline email send failed:', err.message);
          if (notifDoc) {
            await Notification.updateOne(
              { _id: notifDoc._id },
              {
                $set: {
                  'emailDelivery.status': 'failed',
                  'emailDelivery.lastError': err.message
                },
                $inc: { 'emailDelivery.attempts': 1 }
              }
            );
          }
        }
      }
    }
  }

  return {
    dispatched: notifications.length,
    notifications,
    emailsQueued,
    emailsSent
  };
};

const notifyTicketResolved = async ({ ticket, eventKey } = {}) => {
  if (!ticket) return null;
  let candidate = ticket.reporterId || ticket.createdBy;
  if (!candidate && ticket.reportIds?.length) {
    const linkedReport = await Report.findOne({ reportId: { $in: ticket.reportIds } })
      .select('createdBy reporterId')
      .lean();
    candidate = linkedReport?.reporterId || linkedReport?.createdBy || null;
  }
  if (!candidate) return null;
  const recipientId = await resolveRecipientObjectId(candidate);
  if (!recipientId) return null;

  return createPrivateNotification({
    recipientId,
    type: 'ticket_resolved',
    title: `Ticket ${ticket.ticketNumber} resolved`,
    message: `Ticket ${ticket.ticketNumber} (${ticket.category} at ${ticket.ward || 'your ward'}) has been marked as Resolved. Please confirm or reopen the ticket.`,
    ticketId: ticket._id,
    ticketNumber: ticket.ticketNumber,
    actions: ['confirm_resolution', 'reopen'],
    eventKey:
      eventKey ||
      `ticket_resolved:${ticket.ticketNumber}:${ticket.resolvedAt ? new Date(ticket.resolvedAt).toISOString() : 'latest'}`
  });
};

const listMyNotifications = async (userId, { page = 1, limit = 20, unreadOnly = false } = {}) => {
  const parsedPage = Math.max(1, Number(page) || 1);
  const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const skip = (parsedPage - 1) * parsedLimit;

  const filter = { recipientId: userId };
  if (unreadOnly === true || unreadOnly === 'true') {
    filter.read = false;
  }

  const [rawItems, total, unreadCount] = await Promise.all([
    Notification.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parsedLimit)
      .lean(),
    Notification.countDocuments(filter),
    Notification.countDocuments({ recipientId: userId, read: false })
  ]);

  const items = rawItems.map((item) => ({
    ...item,
    id: item._id ? String(item._id) : item.id
  }));

  return {
    items,
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total,
      totalPages: Math.max(1, Math.ceil(total / parsedLimit)),
      unreadCount
    }
  };
};

const getUnreadCount = async (userId) => {
  const unreadCount = await Notification.countDocuments({
    recipientId: userId,
    read: false
  });
  return { unreadCount };
};

const markNotificationRead = async (notificationId, userId) => {
  if (!mongoose.Types.ObjectId.isValid(notificationId)) {
    throw createAppError('Invalid notification ID', 400);
  }

  const updated = await Notification.findOneAndUpdate(
    { _id: notificationId, recipientId: userId },
    {
      $set: {
        read: true,
        readAt: new Date()
      }
    },
    { new: true }
  );

  if (!updated) {
    throw createAppError('Notification not found', 404);
  }

  return updated;
};

const markAllNotificationsRead = async (userId) => {
  const now = new Date();
  const result = await Notification.updateMany(
    { recipientId: userId, read: false },
    {
      $set: {
        read: true,
        readAt: now
      }
    }
  );
  return { modifiedCount: result.modifiedCount || 0 };
};

const getNotificationPreferences = async (userId) => {
  const user = await User.findById(userId)
    .select('preferredLanguage notificationPreferences')
    .lean();
  if (!user) {
    throw createAppError('User not found', 404);
  }
  return {
    preferredLanguage: user.preferredLanguage || 'en',
    notificationPreferences: user.notificationPreferences || {
      inApp: true,
      email: true,
      categories: {
        ticketUpdates: true,
        slaAlerts: true,
        moderationUpdates: true,
        dailyDigest: false
      }
    }
  };
};

const updateNotificationPreferences = async (userId, payload = {}) => {
  const update = {};
  if (payload.preferredLanguage) {
    update.preferredLanguage = payload.preferredLanguage;
  }
  if (typeof payload.inApp === 'boolean') {
    update['notificationPreferences.inApp'] = payload.inApp;
  }
  if (typeof payload.email === 'boolean') {
    update['notificationPreferences.email'] = payload.email;
  }
  if (payload.categories && typeof payload.categories === 'object') {
    for (const key of ['ticketUpdates', 'slaAlerts', 'moderationUpdates', 'dailyDigest']) {
      if (typeof payload.categories[key] === 'boolean') {
        update[`notificationPreferences.categories.${key}`] = payload.categories[key];
      }
    }
  }

  const updated = await User.findByIdAndUpdate(
    userId,
    { $set: update },
    { new: true }
  )
    .select('preferredLanguage notificationPreferences')
    .lean();

  if (!updated) {
    throw createAppError('User not found', 404);
  }

  return {
    preferredLanguage: updated.preferredLanguage || 'en',
    notificationPreferences: updated.notificationPreferences
  };
};

module.exports = {
  NOTIFICATION_CATALOG,
  createPrivateNotification,
  dispatchNotificationEvent,
  notifyTicketResolved,
  listMyNotifications,
  getUnreadCount,
  markNotificationRead,
  markAllNotificationsRead,
  getNotificationPreferences,
  updateNotificationPreferences,
  resolveRecipientObjectId,
  resolveEligibleUsers
};
