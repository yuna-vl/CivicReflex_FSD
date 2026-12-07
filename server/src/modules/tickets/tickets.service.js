/**
 * src/modules/tickets/tickets.service.js
 * 
 * Purpose:
 * Business logic layer for Civic Tickets.
 * Handles ticket queries, lifecycle status state transitions with atomic updates,
 * department assignments, field inspections, and citizen resolution confirmation.
 */

const mongoose = require('mongoose');
const Ticket = require('./ticket.model');
const Report = require('../reports/report.model');
const { checkTransition } = require('../../constants/ticketTransitions');
const { calculateExpectedResolutionDate, getSlaHours } = require('../../constants/sla');
const { getEffectiveSlaSettings, computeInitialSlaFields } = require('../sla/sla.service');
const ApiError = require('../../utils/ApiError');
const { safeEmit } = require('../../utils/events'); // announces events
const { requireAudit, appendAuditInSession, runInAuditTransaction } = require('../audit/audit.service');
const { enqueueOutboxEventInSession, deliverOutboxEventPostCommit } = require('../notifications/outbox.service');
const { invalidateTickerCache } = require('../notices/notices.service');
const logger = require('../../config/logger');

// Cursor serialization helpers for Tickets
const encodeTicketCursor = (item) => {
  if (!item) return null;
  const dateStr = item.submissionDate instanceof Date
    ? item.submissionDate.toISOString()
    : new Date(item.submissionDate || item.createdAt).toISOString();
  const idStr = item._id ? item._id.toString() : '';
  return Buffer.from(`${dateStr}|${idStr}`).toString('base64');
};

const decodeTicketCursor = (cursorStr) => {
  if (!cursorStr || typeof cursorStr !== 'string') return null;
  try {
    const raw = Buffer.from(cursorStr, 'base64').toString('utf8');
    const [dateStr, idStr] = raw.split('|');
    if (!dateStr || !idStr) return null;
    const date = new Date(dateStr);
    if (isNaN(date.getTime())) return null;
    return { date, id: idStr };
  } catch (err) {
    return null;
  }
};

// Optimized list-view fields projection (excludes heavy timeline & inspection arrays)
const TICKET_LIST_PROJECTION = {
  ticketNumber: 1,
  reportIds: 1,
  source: 1,
  currentStatus: 1,
  urgencyLevel: 1,
  ward: 1,
  category: 1,
  issueType: 1,
  subject: 1,
  address: 1,
  submissionDate: 1,
  expectedResolutionDate: 1,
  slaWindowStartAt: 1,
  slaDurationHours: 1,
  slaPausedAt: 1,
  slaTotalPausedMs: 1,
  slaWarnedAt: 1,
  slaBreachedAt: 1,
  escalationLevel: 1,
  adminEscalatedAt: 1,
  assignmentDeadlineAt: 1,
  assignmentEscalatedAt: 1,
  resolvedAt: 1,
  reopenCount: 1,
  assignedOfficerId: 1,
  assignedAuthority: 1,
  priorityScore: 1,
  createdBy: 1,
  createdAt: 1,
  updatedAt: 1
};

/**
 * Retrieves paginated tickets with filtering, cursor/page pagination, and lean projections (newest first)
 * @param {Object} queryParams - Filters (currentStatus, ward, category, assignedOfficerId, cursor, page, limit)
 * @returns {Promise<{ items: Array, nextCursor: string|null, page: number, limit: number, total: number }>}
 */
const getTickets = async (queryParams) => {
  const {
    currentStatus,
    ward,
    category,
    assignedOfficerId,
    cursor,
    page: rawPage,
    limit: rawLimit
  } = queryParams;

  const parsedLimit = parseInt(rawLimit, 10);
  const limit = !isNaN(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 50) : 20;

  const filter = {};
  if (typeof currentStatus === 'string' && currentStatus.trim()) filter.currentStatus = currentStatus.trim();
  if (typeof ward === 'string' && ward.trim()) filter.ward = ward.trim();
  if (typeof category === 'string' && category.trim()) filter.category = category.trim();
  if (typeof assignedOfficerId === 'string' && assignedOfficerId.trim()) {
    filter.assignedOfficerId = assignedOfficerId.trim();
  }

  let queryFilter = filter;
  let useCursor = false;

  if (cursor) {
    const decoded = decodeTicketCursor(cursor);
    if (decoded && mongoose.Types.ObjectId.isValid(decoded.id)) {
      useCursor = true;
      const cursorCondition = {
        $or: [
          { submissionDate: { $lt: decoded.date } },
          { submissionDate: decoded.date, _id: { $lt: new mongoose.Types.ObjectId(decoded.id) } }
        ]
      };
      queryFilter = Object.keys(filter).length > 0
        ? { $and: [filter, cursorCondition] }
        : cursorCondition;
    }
  }

  const parsedPage = parseInt(rawPage, 10);
  const page = !isNaN(parsedPage) && parsedPage > 0 ? parsedPage : 1;
  const skip = useCursor ? 0 : (page - 1) * limit;

  const [rawItems, total] = await Promise.all([
    Ticket.find(queryFilter)
      .select(TICKET_LIST_PROJECTION)
      .sort({ submissionDate: -1, _id: -1 })
      .skip(skip)
      .limit(limit + 1)
      .lean(),
    Ticket.countDocuments(filter)
  ]);

  const hasMore = rawItems.length > limit;
  const itemsSlice = hasMore ? rawItems.slice(0, limit) : rawItems;
  const nextCursor = hasMore ? encodeTicketCursor(itemsSlice[itemsSlice.length - 1]) : null;

  const formattedItems = itemsSlice.map((item) => {
    const ret = { ...item, id: item._id };
    delete ret.__v;
    return ret;
  });

  return {
    items: formattedItems,
    nextCursor,
    page,
    limit,
    total
  };
};

/**
 * Retrieves a single ticket by its unique ticket number (e.g. "CR-2026-9001")
 * @param {string} ticketNumber
 * @returns {Promise<Object>}
 */
const getTicketByNumber = async (ticketNumber) => {
  const ticket = await Ticket.findOne({ ticketNumber: ticketNumber.toUpperCase() });
  if (!ticket) {
    throw new ApiError(404, `Ticket with number '${ticketNumber}' not found`);
  }
  return ticket;
};

/**
 * Central function to apply a validated status change to a ticket.
 * Checks transition permissions, executes atomic findOneAndUpdate to prevent race conditions,
 * updates corresponding timeline milestones, and mirrors status changes to linked reports.
 * 
 * @param {Object|string} ticketOrNumber - Ticket document or ticketNumber string
 * @param {string} newStatus - Target status to transition into
 * @param {Object} actor - Caller identity { role, id, name }
 * @param {string} [note] - Descriptive message or audit note
 * @returns {Promise<Object>} - Updated ticket document
 */
const applyStatusChange = async (ticketOrNumber, newStatus, actor, note) => {
  // 1. Resolve ticket document
  const ticketNumber = typeof ticketOrNumber === 'string'
    ? ticketOrNumber.toUpperCase()
    : ticketOrNumber.ticketNumber.toUpperCase();

  const ticket = await Ticket.findOne({ ticketNumber });
  if (!ticket) {
    throw new ApiError(404, `Ticket with number '${ticketNumber}' not found`);
  }

  const currentStatus = ticket.currentStatus;

  // 2. Validate state machine transition rules
  const { isLifecycleValid, isRoleAllowed } = checkTransition(currentStatus, newStatus, actor.role);

  if (!isLifecycleValid) {
    throw new ApiError(409, `Cannot transition ticket from '${currentStatus}' to '${newStatus}'`);
  }

  if (!isRoleAllowed) {
    throw new ApiError(403, `Role '${actor.role}' cannot move a ticket from ${currentStatus} to ${newStatus}`);
  }

  // 3. Enforce field officer ownership
  if (actor.role === 'field_officer' && ticket.assignedOfficerId !== actor.id) {
    throw new ApiError(403, `Field officer '${actor.name}' (${actor.id}) is not assigned to this ticket`);
  }

  // 3b. Enforce citizen ownership: only the original reporter may confirm or reopen their ticket
  if (actor.role === 'citizen') {
    const linkedReport =
      (Array.isArray(ticket.reportIds) && ticket.reportIds.length > 0
        ? await Report.findOne({ reportId: { $in: ticket.reportIds } }, { createdBy: 1 }).lean()
        : null) || (await Report.findOne({ ticketNumber }, { createdBy: 1 }).lean());

    const creator = linkedReport?.createdBy ? String(linkedReport.createdBy).trim() : null;
    const actorIds = [actor.id, actor.userObjectId].filter(Boolean).map((v) => String(v).trim());
    if (!creator || !actorIds.includes(creator)) {
      throw new ApiError(
        403,
        'Only the citizen who submitted this grievance is authorized to confirm or reopen this ticket'
      );
    }
  }

  // 4. Update timeline stage based on the new status
  // Assigned -> "Assigned", In Progress -> "Execution", Resolved -> "Verification",
  // Citizen-Confirmed -> "Closure", Reopened -> reset "Verification" and "Closure"
  const now = new Date();
  const updatedTimeline = ticket.timeline.map((t) => (t.toObject ? t.toObject() : { ...t }));

  if (newStatus === 'Assigned') {
    const stage = updatedTimeline.find((s) => s.stage === 'Assigned');
    if (stage) {
      stage.completed = true;
      stage.date = now;
      stage.officer = actor.name;
      if (note) stage.description = note;
    }
  } else if (newStatus === 'In Progress') {
    const stage = updatedTimeline.find((s) => s.stage === 'Execution');
    if (stage) {
      stage.completed = true;
      stage.date = now;
      stage.officer = actor.name;
      if (note) stage.description = note;
    }
  } else if (newStatus === 'Resolved') {
    const stage = updatedTimeline.find((s) => s.stage === 'Verification');
    if (stage) {
      stage.completed = true;
      stage.date = now;
      stage.officer = actor.name;
      if (note) stage.description = note;
    }
  } else if (newStatus === 'Citizen-Confirmed') {
    const stage = updatedTimeline.find((s) => s.stage === 'Closure');
    if (stage) {
      stage.completed = true;
      stage.date = now;
      stage.officer = actor.name;
      if (note) stage.description = note;
    }
  } else if (newStatus === 'Reopened - Under Investigation') {
    // Reopened sets Verification and Closure back to not completed
    const verificationStage = updatedTimeline.find((s) => s.stage === 'Verification');
    if (verificationStage) {
      verificationStage.completed = false;
      verificationStage.date = null;
    }
    const closureStage = updatedTimeline.find((s) => s.stage === 'Closure');
    if (closureStage) {
      closureStage.completed = false;
      closureStage.date = null;
    }
  }

  // 4b. Compute SLA lifecycle updates (pause/resume, Resolved, Reopened)
  const slaSet = {};
  const slaPush = {};
  let newReportSlaTarget = null;

  if (newStatus === 'Clarification Requested' && !ticket.slaPausedAt) {
    slaSet.slaPausedAt = now;
  } else if (currentStatus === 'Clarification Requested' && ticket.slaPausedAt) {
    const pausedDeltaMs = Math.max(0, now.getTime() - new Date(ticket.slaPausedAt).getTime());
    slaSet.slaPausedAt = null;
    slaSet.slaTotalPausedMs = (Number(ticket.slaTotalPausedMs) || 0) + pausedDeltaMs;
    if (ticket.expectedResolutionDate) {
      const shifted = new Date(new Date(ticket.expectedResolutionDate).getTime() + pausedDeltaMs);
      slaSet.expectedResolutionDate = shifted;
      newReportSlaTarget = shifted;
    }
    if (ticket.assignmentDeadlineAt && !ticket.assignmentEscalatedAt) {
      slaSet.assignmentDeadlineAt = new Date(new Date(ticket.assignmentDeadlineAt).getTime() + pausedDeltaMs);
    }
  }

  if (newStatus === 'Resolved') {
    const effectiveDeadline = slaSet.expectedResolutionDate || ticket.expectedResolutionDate;
    slaSet.resolvedAt = now;
    slaSet.slaMetAt =
      !ticket.slaBreachedAt && effectiveDeadline && now <= new Date(effectiveDeadline)
        ? now
        : null;
  } else if (newStatus === 'Reopened - Under Investigation') {
    const cycleNum = (Number(ticket.reopenCount) || 0) + 1;
    slaPush.slaHistory = {
      cycle: cycleNum,
      urgencyLevel: ticket.urgencyLevel,
      windowStartAt: ticket.slaWindowStartAt || ticket.submissionDate,
      deadlineAt: ticket.expectedResolutionDate,
      warnedAt: ticket.slaWarnedAt || null,
      breachedAt: ticket.slaBreachedAt || null,
      escalationLevel: ticket.escalationLevel ?? null,
      resolvedAt: ticket.resolvedAt || null,
      reopenedAt: now,
      reason: note || 'Ticket reopened by citizen'
    };

    const settings = await getEffectiveSlaSettings();
    const freshSla = computeInitialSlaFields(ticket.urgencyLevel || 'Medium', now, settings);
    slaSet.reopenCount = cycleNum;
    slaSet.slaWindowStartAt = freshSla.slaWindowStartAt;
    slaSet.slaDurationHours = freshSla.slaDurationHours;
    slaSet.expectedResolutionDate = freshSla.expectedResolutionDate;
    slaSet.assignmentDeadlineAt = freshSla.assignmentDeadlineAt;
    slaSet.slaWarnedAt = null;
    slaSet.slaBreachedAt = null;
    slaSet.slaMetAt = null;
    slaSet.resolvedAt = null;
    slaSet.escalationLevel = null;
    slaSet.slaPausedAt = null;
    slaSet.slaTotalPausedMs = 0;
    newReportSlaTarget = freshSla.expectedResolutionDate;
  }

  // 5. Atomic update ensuring optimistic locking (currentStatus must still match)
  const updateOps = {
    $set: {
      currentStatus: newStatus,
      timeline: updatedTimeline,
      ...slaSet
    }
  };
  if (Object.keys(slaPush).length > 0) {
    updateOps.$push = slaPush;
  }

  let statusOutboxKey = null;

  const updatedTicket = await runInAuditTransaction(async (session) => {
    const updated = await Ticket.findOneAndUpdate(
      {
        ticketNumber,
        currentStatus // Atomic concurrency lock
      },
      updateOps,
      { new: true, session }
    );

    if (!updated) {
      throw new ApiError(409, 'Ticket status has been concurrently modified. Please reload and retry.');
    }

    // 6. Mirror status update and action onto all linked reports
    if (updated.reportIds && updated.reportIds.length > 0) {
      const actionMessage = note
        ? `Ticket ${ticketNumber} status updated to ${newStatus} by ${actor.name} (${actor.role}): ${note}`
        : `Ticket ${ticketNumber} status updated to ${newStatus} by ${actor.name} (${actor.role})`;

      const reportSet = { status: newStatus };
      if (newReportSlaTarget) {
        reportSet.slaTargetDate = newReportSlaTarget;
      }

      await Report.updateMany(
        { reportId: { $in: updated.reportIds } },
        {
          $set: reportSet,
          $push: {
            actionsTaken: {
              timestamp: now,
              action: actionMessage
            }
          }
        },
        { session }
      );
    }

    // Write mandatory audit trail entry in the same transaction
    await appendAuditInSession(session, {
      action: 'STATUS_CHANGED',
      relatedRecord: ticketNumber,
      user: `${actor.name} (${actor.id})`,
      role: actor.role,
      description: `Ticket status transitioned from ${currentStatus} to ${newStatus}${note ? ': ' + note : ''}`
    });

    const stamp = now.toISOString();
    let eventType = null;
    const extra = {};

    if (newStatus === 'Resolved') {
      eventType = 'ticket_resolved';
      statusOutboxKey = `ticket_resolved:${ticketNumber}:${stamp}`;
    } else if (newStatus === 'Reopened - Under Investigation') {
      eventType = 'ticket_reopened';
      extra.reason = note;
      statusOutboxKey = `ticket_reopened:${ticketNumber}:${stamp}`;
    } else if (newStatus === 'Clarification Requested') {
      eventType = 'clarification_requested';
      extra.note = note;
      statusOutboxKey = `clarification_requested:${ticketNumber}:${stamp}`;
    } else if (currentStatus === 'Clarification Requested') {
      eventType = 'clarification_received';
      extra.oldStatus = currentStatus;
      extra.newStatus = newStatus;
      statusOutboxKey = `clarification_received:${ticketNumber}:${stamp}`;
    } else if (newStatus !== 'Assigned') {
      eventType = 'status_change';
      extra.oldStatus = currentStatus;
      extra.newStatus = newStatus;
      statusOutboxKey = `status_change:${ticketNumber}:${newStatus}:${stamp}`;
    }

    if (eventType && statusOutboxKey) {
      await enqueueOutboxEventInSession(session, {
        eventType,
        ticket: {
          ...updated.toObject(),
          reporterId: updated.reporterId || updated.createdBy || null,
          assignedOfficerId: updated.assignedOfficerId || null
        },
        extra: { ...extra, eventKeyPrefix: statusOutboxKey },
        idempotencyKey: statusOutboxKey
      });
    }

    return updated;
  });

  // Announce the status change (after transaction commits)
  safeEmit('ticket.statusChanged', {
    ticketNumber,
    from: currentStatus,
    to: newStatus,
    by: actor.id
  });

  if (statusOutboxKey) {
    try {
      await deliverOutboxEventPostCommit(statusOutboxKey);
    } catch (notifErr) {
      logger.error(
        { err: notifErr, ticketNumber, newStatus },
        '[Ticket] Non-blocking notification dispatch failed'
      );
    }
  }
  if (newStatus === 'Resolved' || newStatus === 'Citizen-Confirmed') {
    invalidateTickerCache().catch((cacheErr) => {
      logger.warn({ err: cacheErr, ticketNumber }, '[Ticker] Cache invalidation failed');
    });
  }

  return updatedTicket;
};

/**
 * Assigns or reassigns a ticket to a municipal department and field officer.
 * Allowed roles: authority, admin.
 * Allowed from: Reported, Verified, Under Review, Escalated, Reopened - Under Investigation, or Assigned.
 * 
 * @param {string} ticketNumber
 * @param {Object} assignData - { department, officerId, officerName, designation, contact, priority, directives }
 * @param {Object} actor - Caller identity
 * @returns {Promise<Object>} - Updated ticket
 */
const assignTicket = async (ticketNumber, assignData, actor) => {
  if (!actor.isAuthority) {
    throw new ApiError(403, `Role '${actor.role}' cannot assign tickets (requires authority or admin)`);
  }

  const ticket = await Ticket.findOne({ ticketNumber: ticketNumber.toUpperCase() });
  if (!ticket) {
    throw new ApiError(404, `Ticket with number '${ticketNumber}' not found`);
  }

  // Check allowed statuses for assignment
  const ALLOWED_ASSIGN_STATUSES = [
    'Reported',
    'Verified',
    'Under Review',
    'Escalated',
    'Reopened - Under Investigation',
    'Assigned'
  ];

  if (!ALLOWED_ASSIGN_STATUSES.includes(ticket.currentStatus)) {
    throw new ApiError(409, `Cannot assign ticket in '${ticket.currentStatus}' status`);
  }

  // Apply assignment details
  ticket.assignedOfficerId = assignData.officerId;
  ticket.assignedAuthority = {
    name: assignData.officerName,
    designation: assignData.designation || '',
    department: assignData.department,
    contact: assignData.contact || ''
  };

  let newDeadline;
  let severityChanged = false;
  if (assignData.priority && assignData.priority !== ticket.urgencyLevel) {
    severityChanged = true;
    const prevUrgency = ticket.urgencyLevel;
    const prevDeadline = ticket.expectedResolutionDate;
    const settings = await getEffectiveSlaSettings();
    const baseStart = new Date(ticket.slaWindowStartAt || ticket.submissionDate);
    const pausedMs = Number(ticket.slaTotalPausedMs) || 0;
    const rawDeadline = calculateExpectedResolutionDate(assignData.priority, baseStart, settings);
    newDeadline = new Date(rawDeadline.getTime() + pausedMs);

    ticket.slaHistory.push({
      cycle: (Number(ticket.reopenCount) || 0) + 1,
      urgencyLevel: prevUrgency,
      windowStartAt: baseStart,
      deadlineAt: prevDeadline,
      warnedAt: ticket.slaWarnedAt || null,
      breachedAt: ticket.slaBreachedAt || null,
      escalationLevel: ticket.escalationLevel ?? null,
      resolvedAt: ticket.resolvedAt || null,
      reopenedAt: null,
      reason: `Severity changed from ${prevUrgency} to ${assignData.priority}`
    });
    ticket.urgencyLevel = assignData.priority;
    ticket.slaDurationHours = getSlaHours(assignData.priority, settings);
    ticket.expectedResolutionDate = newDeadline;
  } else if (assignData.priority) {
    newDeadline = ticket.expectedResolutionDate;
  }

  await ticket.save();

  // Mirror assigned department & officer to linked reports
  const reportUpdates = {
    assignedDepartment: assignData.department,
    assignedOfficer: assignData.officerName
  };
  if (assignData.priority) {
    reportUpdates.severity = assignData.priority;
    reportUpdates.slaTargetDate = newDeadline;
  }
  await Report.updateMany(
    { reportId: { $in: ticket.reportIds } },
    { $set: reportUpdates }
  );

  if (severityChanged) {
    await requireAudit({
      action: 'SLA_DEADLINE_RECOMPUTED',
      relatedRecord: ticket.ticketNumber,
      user: `${actor.name} (${actor.id})`,
      role: actor.role,
      description: `Recomputed SLA deadline to ${newDeadline.toISOString()} after severity change to ${assignData.priority}`
    });
  }

  // If already Assigned, record new assignment in timeline without transition error
  if (ticket.currentStatus === 'Assigned') {
    const stage = ticket.timeline.find((s) => s.stage === 'Assigned');
    if (stage) {
      stage.completed = true;
      stage.date = new Date();
      stage.officer = assignData.officerName;
      if (assignData.directives) stage.description = assignData.directives;
    }

    const reassignOutboxKey = `ticket_assigned:${ticket.ticketNumber}:${assignData.officerId}:${Date.now()}`;
    await runInAuditTransaction(async (session) => {
      await ticket.save({ session });

      await Report.updateMany(
        { reportId: { $in: ticket.reportIds } },
        {
          $push: {
            actionsTaken: {
              timestamp: new Date(),
              action: `Reassigned to ${assignData.officerName} (${assignData.department}) by ${actor.name}`
            }
          }
        },
        { session }
      );

      await enqueueOutboxEventInSession(session, {
        eventType: 'ticket_assigned',
        ticket: {
          ...ticket.toObject(),
          reporterId: ticket.reporterId || ticket.createdBy || null,
          assignedOfficerId: ticket.assignedOfficerId || assignData.officerId || null
        },
        extra: { eventKeyPrefix: reassignOutboxKey },
        idempotencyKey: reassignOutboxKey
      });
    });

    safeEmit('ticket.assigned', {
      ticketNumber: ticket.ticketNumber,
      officerId: assignData.officerId
    });
    try {
      await deliverOutboxEventPostCommit(reassignOutboxKey);
    } catch (notifErr) {
      logger.error({ err: notifErr, ticketNumber: ticket.ticketNumber }, '[Ticket] Non-blocking ticket_assigned notification failed');
    }
    return ticket;
  }

  // Otherwise, transition to Assigned status via applyStatusChange
  const assignedTicket = await applyStatusChange(
    ticket,
    'Assigned',
    actor,
    assignData.directives || `Assigned to ${assignData.officerName} (${assignData.department})`
  );

  safeEmit('ticket.assigned', {
    ticketNumber: assignedTicket.ticketNumber,
    officerId: assignData.officerId
  });

  const assignOutboxKey = `ticket_assigned:${assignedTicket.ticketNumber}:${assignData.officerId}:${Date.now()}`;
  await runInAuditTransaction(async (session) => {
    await appendAuditInSession(session, {
      action: 'TICKET_ASSIGNED',
      relatedRecord: assignedTicket.ticketNumber,
      user: `${actor.name} (${actor.id})`,
      role: actor.role,
      description: `Ticket assigned to officer ${assignData.officerName} (${assignData.department})`
    });

    await enqueueOutboxEventInSession(session, {
      eventType: 'ticket_assigned',
      ticket: {
        ...assignedTicket.toObject(),
        reporterId: assignedTicket.reporterId || assignedTicket.createdBy || null,
        assignedOfficerId: assignedTicket.assignedOfficerId || assignData.officerId || null
      },
      extra: { eventKeyPrefix: assignOutboxKey },
      idempotencyKey: assignOutboxKey
    });
  });

  try {
    await deliverOutboxEventPostCommit(assignOutboxKey);
  } catch (notifErr) {
    logger.error({ err: notifErr, ticketNumber: assignedTicket.ticketNumber }, '[Ticket] Non-blocking ticket_assigned notification failed');
  }

  return assignedTicket;
};

/**
 * Handles field officer inspection actions (start, remarks, mark in progress, photos, completion).
 * Allowed role: field_officer (must be assigned to this ticket).
 * 
 * @param {string} ticketNumber
 * @param {Object} actionData - { action, remarks, photoUrl, note }
 * @param {Object} actor - Caller identity
 * @returns {Promise<Object>} - Updated ticket
 */
const performInspectionAction = async (ticketNumber, actionData, actor) => {
  if (actor.role !== 'field_officer') {
    throw new ApiError(403, `Role '${actor.role}' cannot perform inspection actions (field_officer required)`);
  }

  const ticket = await Ticket.findOne({ ticketNumber: ticketNumber.toUpperCase() });
  if (!ticket) {
    throw new ApiError(404, `Ticket with number '${ticketNumber}' not found`);
  }

  // Enforce ticket ownership
  if (ticket.assignedOfficerId !== actor.id) {
    throw new ApiError(403, `Field officer '${actor.name}' (${actor.id}) is not assigned to this ticket`);
  }

  const { action, remarks, photoUrl, note } = actionData;
  const now = new Date();

  switch (action) {
    case 'start_inspection': {
      if (ticket.currentStatus !== 'Assigned') {
        throw new ApiError(409, `Inspection can only be started when ticket is Assigned (current status: ${ticket.currentStatus})`);
      }
      ticket.inspection.startedAt = now;
      const stage = ticket.timeline.find((s) => s.stage === 'Field Inspection');
      if (stage) {
        stage.completed = true;
        stage.date = now;
        stage.officer = actor.name;
        if (note) stage.description = note;
      }
      await ticket.save();
      return ticket;
    }

    case 'submit_remarks': {
      if (!ticket.inspection || !ticket.inspection.startedAt) {
        throw new ApiError(409, 'Cannot submit remarks: inspection has not been started yet');
      }
      if (!remarks || remarks.trim() === '') {
        throw new ApiError(400, 'Remarks cannot be empty');
      }
      ticket.inspection.remarks = remarks.trim();
      await ticket.save();
      return ticket;
    }

    case 'mark_in_progress': {
      if (!ticket.inspection || !ticket.inspection.startedAt) {
        throw new ApiError(409, 'Cannot mark in progress: inspection has not been started yet');
      }
      if (ticket.currentStatus !== 'Assigned') {
        throw new ApiError(409, `Ticket can only be marked in progress from Assigned status (current status: ${ticket.currentStatus})`);
      }
      return applyStatusChange(ticket, 'In Progress', actor, note || 'Field repair operations in progress');
    }

    case 'upload_before_photo': {
      if (!photoUrl || photoUrl.trim() === '') {
        throw new ApiError(400, 'photoUrl is required for upload_before_photo');
      }
      ticket.inspection.beforePhotoUrl = photoUrl.trim();
      await ticket.save();
      return ticket;
    }

    case 'upload_after_photo': {
      if (!photoUrl || photoUrl.trim() === '') {
        throw new ApiError(400, 'photoUrl is required for upload_after_photo');
      }
      if (ticket.currentStatus !== 'In Progress') {
        throw new ApiError(409, `After photo can only be uploaded when ticket is In Progress (current status: ${ticket.currentStatus})`);
      }
      ticket.inspection.afterPhotoUrl = photoUrl.trim();
      await ticket.save();
      return ticket;
    }

    case 'submit_completion': {
      if (!ticket.inspection || !ticket.inspection.afterPhotoUrl) {
        throw new ApiError(409, 'Cannot submit completion without an after-repair photo');
      }
      if (ticket.currentStatus !== 'In Progress') {
        throw new ApiError(409, `Completion can only be submitted when ticket is In Progress (current status: ${ticket.currentStatus})`);
      }
      ticket.inspection.completionNote = note || remarks || 'Work completed successfully';
      ticket.inspection.completedAt = now;
      await ticket.save();
      return applyStatusChange(ticket, 'Resolved', actor, note || 'Repair completed and submitted for verification');
    }

    default:
      throw new ApiError(400, `Unknown inspection action: '${action}'`);
  }
};

/**
 * Handles citizen resolution confirmation or dispute.
 * Allowed role: citizen.
 * Only allowed when ticket is in 'Resolved' status.
 * 
 * @param {string} ticketNumber
 * @param {Object} confirmData - { decision: 'confirm' | 'dispute', comment }
 * @param {Object} actor - Caller identity
 * @returns {Promise<Object>} - Updated ticket
 */
const confirmTicket = async (ticketNumber, confirmData, actor) => {
  if (actor.role !== 'citizen') {
    throw new ApiError(403, `Role '${actor.role}' cannot confirm or dispute tickets (citizen required)`);
  }

  const ticket = await Ticket.findOne({ ticketNumber: ticketNumber.toUpperCase() });
  if (!ticket) {
    throw new ApiError(404, `Ticket with number '${ticketNumber}' not found`);
  }

  // Ensure only the citizen who lodged the grievance can confirm or dispute
  if (ticket.createdBy && ticket.createdBy !== actor.id) {
    throw new ApiError(403, 'Only the citizen who lodged this grievance can confirm or dispute resolution');
  }

  if (ticket.currentStatus !== 'Resolved') {
    throw new ApiError(409, `Cannot confirm or dispute: ticket is in '${ticket.currentStatus}' status (must be Resolved)`);
  }

  const { decision, comment } = confirmData;

  if (decision === 'confirm') {
    return applyStatusChange(
      ticket,
      'Citizen-Confirmed',
      actor,
      comment || 'Citizen verified and confirmed resolution'
    );
  }

  if (decision === 'dispute') {
    if (!comment || comment.trim() === '') {
      throw new ApiError(400, 'Comment is required when disputing resolution');
    }
    return applyStatusChange(
      ticket,
      'Reopened - Under Investigation',
      actor,
      comment.trim()
    );
  }

  throw new ApiError(400, `Invalid decision: '${decision}' (must be confirm or dispute)`);
};

module.exports = {
  getTickets,
  getTicketByNumber,
  applyStatusChange,
  assignTicket,
  performInspectionAction,
  confirmTicket
};
