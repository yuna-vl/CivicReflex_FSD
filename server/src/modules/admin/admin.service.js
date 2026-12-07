/**
 * src/modules/admin/admin.service.js
 * 
 * Purpose:
 * Core administrative service layer handling user governance, moderation workflows,
 * municipal wards, department maintenance, settings, and operational metrics.
 */

const User = require('../users/user.model');
const Report = require('../reports/report.model');
const Ticket = require('../tickets/ticket.model');
const Ward = require('../wards/ward.model');
const Category = require('../categories/category.model');
const Settings = require('../settings/settings.model');
const Department = require('../departments/department.model');
const ApiError = require('../../utils/ApiError');
const { nodeEnv } = require('../../config/env');
const { nextSequence } = require('../../utils/counter');
const { hashPassword } = require('../../utils/token');
const { logAudit, requireAudit, appendAuditInSession, runInAuditTransaction } = require('../audit/audit.service');
const { setCachedSlaHours } = require('../../constants/sla');
const { enqueueOutboxEventInSession, deliverOutboxEventPostCommit } = require('../notifications/outbox.service');
const { getSlaHealth } = require('../sla/sla.service');
const SlaSweepLog = require('../sla/slaSweepLog.model');
const Notification = require('../notifications/notification.model');
const NotificationOutbox = require('../notifications/notificationOutbox.model');
const WorkerHeartbeat = require('../workers/workerHeartbeat.model');
const deadLetter = require('../../queues/deadLetter');

// =============================================================================
// USER MANAGEMENT (Part 2)
// =============================================================================

const getUsers = async (queryParams) => {
  const { role, accountStatus, q, sort = 'memberSince', page: rawPage, limit: rawLimit } = queryParams;

  const page = parseInt(rawPage, 10) > 0 ? parseInt(rawPage, 10) : 1;
  const limit = parseInt(rawLimit, 10) > 0 ? Math.min(parseInt(rawLimit, 10), 100) : 20;
  const skip = (page - 1) * limit;

  const filter = {};
  if (nodeEnv === 'production') {
    filter.isSeed = { $ne: true };
  }
  if (typeof role === 'string' && ['citizen', 'authority', 'field_officer', 'admin'].includes(role)) {
    filter.role = role;
  }
  if (typeof accountStatus === 'string' && ['Active', 'Suspended'].includes(accountStatus)) {
    filter.accountStatus = accountStatus;
  }
  if (typeof q === 'string' && q.trim()) {
    const regex = new RegExp(q.trim().replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&'), 'i');
    filter.$or = [
      { name: regex },
      { email: regex },
      { phone: regex },
      { ward: regex },
      { userCode: regex }
    ];
  }

  const sortOrder = sort === 'name' ? { name: 1 } : { memberSince: -1 };

  const [items, total] = await Promise.all([
    User.find(filter).sort(sortOrder).skip(skip).limit(limit),
    User.countDocuments(filter)
  ]);

  return { items, page, limit, total };
};

const createUser = async (userData, creator) => {
  const existing = await User.findOne({ email: userData.email.toLowerCase() });
  if (existing) {
    throw new ApiError(409, 'Email is already registered');
  }

  const seq = await nextSequence('users', 1001);
  const userCode = `USR-${seq}`;
  const passwordHash = await hashPassword(userData.password);

  const newUser = new User({
    userCode,
    name: userData.name,
    email: userData.email.toLowerCase(),
    passwordHash,
    role: userData.role || 'citizen',
    designation: userData.designation,
    department: userData.department,
    ward: userData.ward,
    phone: userData.phone,
    badgeNumber: userData.badgeNumber,
    accountStatus: 'Active',
    memberSince: new Date()
  });

  const savedUser = await newUser.save();

  await requireAudit({
    action: 'USER_CREATED',
    relatedRecord: savedUser.userCode,
    user: `${creator.name} (${creator.userCode})`,
    role: creator.role,
    description: `Created new user ${savedUser.name} (${savedUser.userCode}) with role '${savedUser.role}'`
  });

  return savedUser;
};

const suspendUser = async (identifier, reason, actor) => {
  if (!reason || !reason.trim()) {
    throw new ApiError(400, 'Suspension reason is required');
  }

  const user = await User.findOne({
    $or: [{ userCode: identifier }, { _id: identifier.match(/^[0-9a-fA-F]{24}$/) ? identifier : null }]
  });

  if (!user) {
    throw new ApiError(404, `User '${identifier}' not found`);
  }

  if (user.userCode === actor.userCode) {
    throw new ApiError(400, 'Admins cannot suspend their own account');
  }

  user.accountStatus = 'Suspended';
  user.suspensionReason = reason.trim();
  user.refreshTokenHash = undefined; // Invalidate current session
  await user.save();

  await requireAudit({
    action: 'USER_SUSPENDED',
    relatedRecord: user.userCode,
    user: `${actor.name} (${actor.userCode})`,
    role: actor.role,
    description: `Suspended user ${user.name} (${user.userCode}). Reason: ${reason}`
  });

  return user;
};

const reinstateUser = async (identifier, actor) => {
  const user = await User.findOne({
    $or: [{ userCode: identifier }, { _id: identifier.match(/^[0-9a-fA-F]{24}$/) ? identifier : null }]
  });

  if (!user) {
    throw new ApiError(404, `User '${identifier}' not found`);
  }

  user.accountStatus = 'Active';
  user.suspensionReason = undefined;
  await user.save();

  await requireAudit({
    action: 'USER_REINSTATED',
    relatedRecord: user.userCode,
    user: `${actor.name} (${actor.userCode})`,
    role: actor.role,
    description: `Reinstated user ${user.name} (${user.userCode}) to Active status`
  });

  return user;
};

const updateUser = async (identifier, updateData, actor) => {
  const user = await User.findOne({
    $or: [{ userCode: identifier }, { _id: identifier.match(/^[0-9a-fA-F]{24}$/) ? identifier : null }]
  });

  if (!user) {
    throw new ApiError(404, `User '${identifier}' not found`);
  }

  if (user.userCode === actor.userCode && updateData.role && updateData.role !== actor.role) {
    throw new ApiError(400, 'Admins cannot change their own role');
  }

  if (
    user.userCode === actor.userCode &&
    updateData.accountStatus &&
    updateData.accountStatus === 'Suspended'
  ) {
    throw new ApiError(400, 'Admins cannot suspend their own account');
  }

  const allowedUpdates = {};
  if (updateData.name !== undefined) allowedUpdates.name = updateData.name;
  if (updateData.role !== undefined) allowedUpdates.role = updateData.role;
  if (updateData.designation !== undefined) allowedUpdates.designation = updateData.designation;
  if (updateData.department !== undefined) allowedUpdates.department = updateData.department;
  if (updateData.ward !== undefined) allowedUpdates.ward = updateData.ward;
  if (updateData.phone !== undefined) allowedUpdates.phone = updateData.phone;
  if (updateData.badgeNumber !== undefined) allowedUpdates.badgeNumber = updateData.badgeNumber;
  if (updateData.accountStatus !== undefined) allowedUpdates.accountStatus = updateData.accountStatus;

  const updated = await User.findByIdAndUpdate(user._id, { $set: allowedUpdates }, { new: true });

  await requireAudit({
    action: 'USER_PROFILE_UPDATED',
    relatedRecord: updated.userCode,
    user: `${actor.name} (${actor.userCode})`,
    role: actor.role,
    description: `Updated user profile ${updated.name} (${updated.userCode})`
  });

  return updated;
};

// =============================================================================
// MODERATION (Part 4)
// =============================================================================

const getModerationReports = async (view = 'queue') => {
  if (view === 'history') {
    return Report.find({
      moderationStatus: { $ne: 'Pending', $exists: true },
      'moderationHistory.0': { $exists: true }
    }).sort({ updatedAt: -1 });
  }

  // Queue view (Pending or flagged)
  return Report.find({
    $or: [{ isFlagged: true }, { moderationStatus: 'Pending' }]
  }).sort({ reportedAt: -1 });
};

const decideModeration = async (reportId, decisionData, actor) => {
  const { action, reason, duplicateOf } = decisionData;
  const ALLOWED_ACTIONS = ['approve', 'reject', 'duplicate', 'clarify', 'escalate'];

  if (!ALLOWED_ACTIONS.includes(action)) {
    throw new ApiError(400, `Invalid moderation action: '${action}'. Allowed: ${ALLOWED_ACTIONS.join(', ')}`);
  }

  if (['reject', 'clarify', 'escalate'].includes(action) && (!reason || !reason.trim())) {
    throw new ApiError(400, `Reason is required for moderation action '${action}'`);
  }

  if (action === 'duplicate' && (!duplicateOf || !duplicateOf.trim())) {
    throw new ApiError(400, 'duplicateOf ticket number is required for duplicate action');
  }

  const report = await Report.findOne({ reportId });
  if (!report) {
    throw new ApiError(404, `Report with ID '${reportId}' not found`);
  }

  const now = new Date();
  let newReportStatus;
  let newModerationStatus;
  let timelineTitle;
  let timelineDesc;

  switch (action) {
    case 'approve':
      report.isFlagged = false;
      newReportStatus = 'Reported';
      newModerationStatus = 'Approved';
      timelineTitle = 'Moderation Approved';
      timelineDesc = 'Report verified and released to active civic queue';
      break;
    case 'reject':
      newReportStatus = 'Rejected by Moderation';
      newModerationStatus = 'Rejected';
      timelineTitle = 'Rejected by Moderation';
      timelineDesc = reason;
      break;
    case 'duplicate':
      newReportStatus = 'Duplicate';
      newModerationStatus = 'Duplicate';
      timelineTitle = 'Marked as Duplicate';
      timelineDesc = `Duplicate of ticket ${duplicateOf}`;
      break;
    case 'clarify':
      newReportStatus = 'Clarification Requested';
      newModerationStatus = 'Clarification Requested';
      timelineTitle = 'Clarification Requested';
      timelineDesc = reason;
      break;
    case 'escalate':
      newReportStatus = 'Escalated';
      newModerationStatus = 'Escalated';
      timelineTitle = 'Escalated by Moderation';
      timelineDesc = reason;
      break;
  }

  report.status = newReportStatus;
  report.moderationStatus = newModerationStatus;
  report.moderationHistory.push({
    action,
    by: `${actor.name} (${actor.userCode})`,
    reason: reason || '',
    duplicateOf: duplicateOf || '',
    at: now
  });

  report.actionsTaken.push({
    timestamp: now,
    action: `Moderation action '${action}' applied by ${actor.name} (${actor.userCode})`
  });

  let moderationOutboxKey = null;

  await runInAuditTransaction(async (session) => {
    await report.save({ session });

    // Mirror to linked Ticket
    if (report.ticketNumber) {
      const ticket = await Ticket.findOne({ ticketNumber: report.ticketNumber }).session(session);
      if (ticket) {
        if (newReportStatus === 'Clarification Requested' && !ticket.slaPausedAt) {
          ticket.slaPausedAt = now;
        } else if (ticket.currentStatus === 'Clarification Requested' && ticket.slaPausedAt && newReportStatus !== 'Clarification Requested') {
          const pausedDeltaMs = Math.max(0, now.getTime() - new Date(ticket.slaPausedAt).getTime());
          ticket.slaPausedAt = null;
          ticket.slaTotalPausedMs = (Number(ticket.slaTotalPausedMs) || 0) + pausedDeltaMs;
          if (ticket.expectedResolutionDate) {
            ticket.expectedResolutionDate = new Date(new Date(ticket.expectedResolutionDate).getTime() + pausedDeltaMs);
          }
          if (ticket.assignmentDeadlineAt && !ticket.assignmentEscalatedAt) {
            ticket.assignmentDeadlineAt = new Date(new Date(ticket.assignmentDeadlineAt).getTime() + pausedDeltaMs);
          }
        }
        ticket.currentStatus = newReportStatus;
        ticket.timeline.push({
          stage: 'Moderation',
          title: timelineTitle,
          description: timelineDesc || '',
          date: now,
          completed: true,
          officer: actor.name
        });
        await ticket.save({ session });
      }
    }

    await appendAuditInSession(session, {
      action: 'REPORT_MODERATED',
      relatedRecord: report.reportId,
      user: `${actor.name} (${actor.userCode})`,
      role: actor.role,
      description: `Moderated report ${report.reportId} with action '${action}' -> ${newReportStatus}`
    });

    const moderationEventMap = {
      approve: 'report_verified',
      reject: 'report_rejected',
      clarify: 'clarification_requested',
      escalate: 'sla_escalation'
    };
    const eventType = moderationEventMap[action];
    const reporterId = report.reporterId || report.createdBy || null;
    if (eventType && (reporterId || eventType === 'sla_escalation')) {
      moderationOutboxKey = `${eventType}:${report.reportId}:${now.toISOString()}`;
      await enqueueOutboxEventInSession(session, {
        eventType,
        report: {
          ...report.toObject(),
          reportNumber: report.reportId,
          reporterId
        },
        ticket: report.ticketNumber
          ? {
              ticketNumber: report.ticketNumber,
              reporterId,
              category: report.category,
              ward: report.wardNumber || report.ward,
              department: report.assignedDepartment || null,
              isAnonymous: report.isAnonymous
            }
          : null,
        extra: {
          reason,
          note: reason,
          eventKeyPrefix: moderationOutboxKey
        },
        idempotencyKey: moderationOutboxKey
      });
    }
  });

  if (moderationOutboxKey) {
    try {
      await deliverOutboxEventPostCommit(moderationOutboxKey);
    } catch (notifErr) {
      console.error('[admin.service] Non-blocking moderation notification failed:', notifErr.message);
    }
  }

  return report;
};

// =============================================================================
// WARDS (Part 4)
// =============================================================================

const getWardsWithStats = async (queryParams = {}) => {
  const filter = {};
  if (typeof queryParams.corporationId === 'string' && queryParams.corporationId.trim()) {
    const cid = Number(queryParams.corporationId);
    if (Number.isFinite(cid)) filter.corporationId = cid;
  }
  if (typeof queryParams.corporationCode === 'string' && queryParams.corporationCode.trim()) {
    filter.corporationCode = queryParams.corporationCode.trim();
  }
  if (typeof queryParams.division === 'string' && queryParams.division.trim()) {
    filter['division.name'] = queryParams.division.trim();
  }
  if (typeof queryParams.subdivision === 'string' && queryParams.subdivision.trim()) {
    filter['subdivision.name'] = queryParams.subdivision.trim();
  }
  if (typeof queryParams.status === 'string' && queryParams.status.trim()) {
    filter.status = queryParams.status.trim();
  }

  const wards = await Ward.find(filter, { geometry: 0 })
    .sort({ corporationId: 1, wardNo: 1, wardNumber: 1 })
    .lean();

  // Calculate grievance metrics per stable wardUid (or fallback ward key for unmigrated tickets)
  const stats = await Ticket.aggregate([
    {
      $group: {
        _id: { $ifNull: ['$wardUid', '$ward'] },
        totalGrievances: { $sum: 1 },
        resolvedGrievances: {
          $sum: {
            $cond: [{ $in: ['$currentStatus', ['Resolved', 'Citizen-Confirmed']] }, 1, 0]
          }
        }
      }
    }
  ]);

  const statsMap = {};
  stats.forEach((s) => {
    if (s._id) {
      statsMap[s._id] = {
        totalGrievances: s.totalGrievances,
        resolvedGrievances: s.resolvedGrievances,
        resolutionRate:
          s.totalGrievances > 0 ? Math.round((s.resolvedGrievances / s.totalGrievances) * 100) : 0
      };
    }
  });

  return wards.map((w) => {
    const wardStat = statsMap[w.wardUid] || statsMap[w.wardNumber] || {
      totalGrievances: 0,
      resolvedGrievances: 0,
      resolutionRate: 0
    };
    return {
      ...w,
      id: w.wardUid || w._id,
      totalGrievances: wardStat.totalGrievances,
      resolvedGrievances: wardStat.resolvedGrievances,
      resolutionRate: wardStat.resolutionRate
    };
  });
};

const createWard = async (wardData, actor = null) => {
  const existing = await Ward.findOne({ wardNumber: wardData.wardNumber });
  if (existing) {
    throw new ApiError(409, `Ward with number '${wardData.wardNumber}' already exists`);
  }

  const ward = new Ward({
    wardNumber: wardData.wardNumber,
    wardName: wardData.wardName,
    zone: wardData.zone,
    assignedAuthority: wardData.assignedAuthority,
    fieldOfficers: wardData.fieldOfficers || [],
    status: wardData.status || 'Active'
  });
  const saved = await ward.save();

  if (actor) {
    await requireAudit({
      action: 'WARD_ADDED',
      relatedRecord: saved.wardNumber,
      user: `${actor.name} (${actor.userCode})`,
      role: actor.role,
      description: `Ward ${saved.wardNumber} (${saved.wardName}) created in ${saved.zone}`
    });
  }

  return saved;
};

const updateWard = async (wardIdentifier, updateData, actor = null) => {
  const allowedUpdates = {};
  if (updateData.assignedAuthority !== undefined) allowedUpdates.assignedAuthority = updateData.assignedAuthority;
  if (updateData.fieldOfficers !== undefined) allowedUpdates.fieldOfficers = updateData.fieldOfficers;
  if (updateData.status !== undefined) allowedUpdates.status = updateData.status;

  const ward = await Ward.findOneAndUpdate(
    { $or: [{ wardUid: wardIdentifier }, { wardNumber: wardIdentifier }] },
    { $set: allowedUpdates },
    { new: true }
  );
  if (!ward) {
    throw new ApiError(404, `Ward '${wardIdentifier}' not found`);
  }

  if (actor) {
    await requireAudit({
      action: 'WARD_CONFIG_UPDATED',
      relatedRecord: ward.wardUid || ward.wardNumber,
      user: `${actor.name} (${actor.userCode})`,
      role: actor.role,
      description: `Ward ${ward.wardUid || ward.wardNumber} (${ward.wardName}) operational configuration updated`
    });
  }

  return ward;
};

const deleteWard = async (wardNumber, actor = null) => {
  const ward = await Ward.findOneAndDelete({ wardNumber });
  if (!ward) {
    throw new ApiError(404, `Ward '${wardNumber}' not found`);
  }

  if (actor) {
    await requireAudit({
      action: 'WARD_REMOVED',
      relatedRecord: ward.wardNumber,
      user: `${actor.name} (${actor.userCode})`,
      role: actor.role,
      description: `Ward ${ward.wardNumber} (${ward.wardName}) removed from municipal directory`
    });
  }

  return ward;
};

// =============================================================================
// DEPARTMENTS (Part 4)
// =============================================================================

const updateDepartment = async (code, updateData, actor = null) => {
  const normalizedCode = String(code || '').trim().toUpperCase();
  const allowedUpdates = {};
  if (updateData.name !== undefined) allowedUpdates.name = updateData.name;
  if (updateData.description !== undefined) allowedUpdates.description = updateData.description;
  if (updateData.administrativeScope !== undefined) allowedUpdates.administrativeScope = updateData.administrativeScope;
  if (updateData.corporationName !== undefined) allowedUpdates.corporationName = updateData.corporationName;
  if (updateData.parentAuthority !== undefined) allowedUpdates.parentAuthority = updateData.parentAuthority;
  if (updateData.officialWebsite !== undefined) allowedUpdates.officialWebsite = updateData.officialWebsite;
  if (updateData.nodalOfficer !== undefined) allowedUpdates.nodalOfficer = updateData.nodalOfficer;
  if (updateData.nodalOfficerId !== undefined) allowedUpdates.nodalOfficerId = updateData.nodalOfficerId;
  if (updateData.budgetAllocated !== undefined) allowedUpdates.budgetAllocated = updateData.budgetAllocated;
  if (updateData.budgetAllocation !== undefined) allowedUpdates.budgetAllocation = updateData.budgetAllocation;
  if (updateData.contactEmail !== undefined) allowedUpdates.contactEmail = updateData.contactEmail;
  if (updateData.departmentContact !== undefined) allowedUpdates.departmentContact = updateData.departmentContact;
  if (updateData.verificationStatus !== undefined) {
    allowedUpdates.verificationStatus = updateData.verificationStatus;
    if (updateData.verificationStatus === 'verified') {
      allowedUpdates.lastVerifiedAt = new Date();
    }
  }
  if (updateData.isActive !== undefined) {
    allowedUpdates.isActive = updateData.isActive;
    if (updateData.isActive) {
      allowedUpdates.deactivatedAt = null;
      allowedUpdates.deactivatedReason = '';
    }
  }

  const dept = await Department.findOneAndUpdate(
    { code: normalizedCode },
    { $set: allowedUpdates },
    { new: true, runValidators: true }
  );
  if (!dept) {
    throw new ApiError(404, `Department with code '${normalizedCode}' not found`);
  }

  if (actor) {
    await requireAudit({
      action: 'DEPARTMENT_UPDATED',
      relatedRecord: dept.code,
      user: `${actor.name} (${actor.userCode})`,
      role: actor.role,
      description: `Department '${dept.name}' (${dept.code}) updated`
    });
  }

  const departmentsService = require('../departments/departments.service');
  const metricsMap = await departmentsService.computeDepartmentMetricsMap();
  return departmentsService.formatDepartmentWithMetrics(dept, metricsMap);
};

const deleteDepartment = async (code, actor = null) => {
  const departmentsService = require('../departments/departments.service');
  const { department } = await departmentsService.deactivateDepartment(code, { actor });
  return department;
};

// =============================================================================
// CATEGORIES (Part 4)
// =============================================================================

const getCategories = async (adminView = false) => {
  const filter = adminView ? {} : { status: 'Active' };
  return Category.find(filter).sort({ name: 1 });
};

const createCategory = async (catData, actor = null) => {
  const existing = await Category.findOne({ name: catData.name });
  if (existing) {
    throw new ApiError(409, `Category '${catData.name}' already exists`);
  }
  const category = new Category({
    name: catData.name,
    department: catData.department,
    defaultPriority: catData.defaultPriority || 'Medium',
    defaultSlaHours: catData.defaultSlaHours ?? 48,
    status: catData.status || 'Active',
    description: catData.description
  });
  const saved = await category.save();

  if (actor) {
    await requireAudit({
      action: 'CATEGORY_ADDED',
      relatedRecord: String(saved._id),
      user: `${actor.name} (${actor.userCode})`,
      role: actor.role,
      description: `Civic category '${saved.name}' created (SLA: ${saved.defaultSlaHours}h)`
    });
  }

  return saved;
};

const updateCategory = async (id, updateData, actor = null) => {
  const allowedUpdates = {};
  if (updateData.name !== undefined) allowedUpdates.name = updateData.name;
  if (updateData.department !== undefined) allowedUpdates.department = updateData.department;
  if (updateData.defaultPriority !== undefined) allowedUpdates.defaultPriority = updateData.defaultPriority;
  if (updateData.defaultSlaHours !== undefined) allowedUpdates.defaultSlaHours = updateData.defaultSlaHours;
  if (updateData.status !== undefined) allowedUpdates.status = updateData.status;
  if (updateData.description !== undefined) allowedUpdates.description = updateData.description;

  const category = await Category.findByIdAndUpdate(id, { $set: allowedUpdates }, { new: true });
  if (!category) {
    throw new ApiError(404, `Category '${id}' not found`);
  }

  if (actor) {
    await requireAudit({
      action: 'CATEGORY_UPDATED',
      relatedRecord: String(category._id),
      user: `${actor.name} (${actor.userCode})`,
      role: actor.role,
      description: `Civic category '${category.name}' updated (status: ${category.status})`
    });
  }

  return category;
};

// =============================================================================
// SETTINGS (Part 4)
// =============================================================================

const getSettings = async () => {
  const {
    initializeSlaSettings
  } = require('../settings/settings.service');

  await initializeSlaSettings({ createIfMissing: true });
  let settings = await Settings.findOne().sort({ isSeed: 1, updatedAt: -1 });
  if (!settings) {
    settings = new Settings({});
    await settings.save();
  }
  setCachedSlaHours(settings);
  return settings;
};

const updateSettings = async (updateData, actor) => {
  const { validateSlaSettings } = require('../settings/settings.service');

  let settings = await Settings.findOne().sort({ isSeed: 1, updatedAt: -1 });
  if (!settings) {
    settings = new Settings(updateData);
  } else {
    Object.assign(settings, updateData);
  }

  const validation = validateSlaSettings(settings);
  if (!validation.valid) {
    throw new ApiError(400, validation.error);
  }

  const saved = await settings.save();
  setCachedSlaHours(saved);

  await requireAudit({
    action: 'SETTINGS_UPDATED',
    relatedRecord: 'SYSTEM_SETTINGS',
    user: `${actor.name} (${actor.userCode})`,
    role: actor.role,
    description: 'Updated municipal portal operational settings and SLA thresholds'
  });

  return saved;
};

// =============================================================================
// OVERVIEW (Part 4)
// =============================================================================

const getOverview = async () => {
  const seedFilter = nodeEnv === 'production' ? { isSeed: { $ne: true } } : {};

  const [
    userStats,
    reportsCount,
    ticketStatusStats,
    pendingModerationCount,
    wardsCount,
    departmentsCount,
    corporationStats
  ] = await Promise.all([
    User.aggregate([
      ...(nodeEnv === 'production' ? [{ $match: { isSeed: { $ne: true } } }] : []),
      {
        $group: {
          _id: '$role',
          count: { $sum: 1 }
        }
      }
    ]),
    Report.countDocuments({ ...seedFilter, moderationStatus: { $ne: 'Rejected' } }),
    Ticket.aggregate([
      ...(nodeEnv === 'production' ? [{ $match: { isSeed: { $ne: true } } }] : []),
      {
        $group: {
          _id: '$currentStatus',
          count: { $sum: 1 }
        }
      }
    ]),
    Report.countDocuments({
      ...seedFilter,
      $or: [{ isFlagged: true }, { moderationStatus: 'Pending' }]
    }),
    Ward.countDocuments({ isSeed: { $ne: true }, wardUid: { $exists: true, $ne: null } }),
    Department.countDocuments({ isActive: { $ne: false } }),
    Report.aggregate([
      { $match: { ...seedFilter, moderationStatus: { $ne: 'Rejected' } } },
      {
        $group: {
          _id: { $ifNull: ['$corporationName', 'Unassigned'] },
          corporationId: { $first: '$corporationId' },
          total: { $sum: 1 },
          resolved: {
            $sum: {
              $cond: [{ $in: ['$status', ['Resolved', 'Citizen-Confirmed']] }, 1, 0]
            }
          }
        }
      },
      { $sort: { corporationId: 1, _id: 1 } }
    ])
  ]);

  const usersByRole = {
    citizen: 0,
    authority: 0,
    field_officer: 0,
    admin: 0,
    total: 0
  };

  userStats.forEach((u) => {
    if (usersByRole[u._id] !== undefined) {
      usersByRole[u._id] = u.count;
    }
    usersByRole.total += u.count;
  });

  const ticketsByStatus = {};
  ticketStatusStats.forEach((t) => {
    if (t._id) {
      ticketsByStatus[t._id] = t.count;
    }
  });

  return {
    users: usersByRole,
    reports: reportsCount,
    tickets: ticketsByStatus,
    pendingModeration: pendingModerationCount,
    wards: wardsCount,
    departments: departmentsCount,
    byCorporation: corporationStats
  };
};

const assertAdminActor = (actor) => {
  if (!actor || actor.role !== 'admin') {
    throw new ApiError(403, 'Administrator privileges required');
  }
};

const getSlaHealthReport = async ({ page = 1, limit = 10 } = {}, actor) => {
  assertAdminActor(actor);
  const parsedPage = Math.max(1, Number(page) || 1);
  const parsedLimit = Math.min(50, Math.max(1, Number(limit) || 10));
  const skip = (parsedPage - 1) * parsedLimit;
  const staleCutoff = Date.now() - 2 * 60 * 1000;

  const [health, sweepLogs, totalSweeps, rawWorkers, lastSuccessSweep, lastFailedSweep] = await Promise.all([
    getSlaHealth(),
    SlaSweepLog.find()
      .sort({ startedAt: -1 })
      .skip(skip)
      .limit(parsedLimit)
      .lean(),
    SlaSweepLog.countDocuments(),
    WorkerHeartbeat.find().sort({ lastHeartbeatAt: -1 }).limit(20).lean(),
    SlaSweepLog.findOne({ status: 'success' }).sort({ completedAt: -1 }).lean(),
    SlaSweepLog.findOne({ status: { $in: ['failed', 'partial'] } }).sort({ completedAt: -1 }).lean()
  ]);

  const workers = rawWorkers.map((w) => {
    const hbMs = w.lastHeartbeatAt ? new Date(w.lastHeartbeatAt).getTime() : 0;
    const effectiveStatus =
      w.status === 'stopped' ? 'stopped' : hbMs >= staleCutoff ? 'online' : 'stale';
    return {
      workerId: w.workerId,
      pid: w.pid,
      status: effectiveStatus,
      queues: w.queues || [],
      lastHeartbeatAt: w.lastHeartbeatAt,
      startedAt: w.startedAt,
      stoppedAt: w.stoppedAt || null
    };
  });

  return {
    health,
    sweepLogs,
    lastSuccessSweep,
    lastFailedSweep,
    workers,
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total: totalSweeps,
      totalPages: Math.max(1, Math.ceil(totalSweeps / parsedLimit))
    }
  };
};

const replayDlqJob = async (dlqJobId, actor) => {
  assertAdminActor(actor);
  const cleanId = String(dlqJobId || '').trim();
  if (!cleanId) {
    throw new ApiError(400, 'DLQ job ID is required');
  }

  const result = await deadLetter.replayDeadLetterJob(cleanId);
  if (!result || !result.replayed) {
    const reason = result?.reason || 'replay_failed';
    if (reason === 'not_found') {
      throw new ApiError(404, `Dead-letter job '${cleanId}' not found`);
    }
    if (reason === 'already_replayed') {
      throw new ApiError(409, `Dead-letter job '${cleanId}' has already been replayed`);
    }
    if (['unsupported_queue', 'unsupported_job_name', 'invalid_payload', 'invalid_job_id'].includes(reason)) {
      throw new ApiError(400, `Dead-letter job '${cleanId}' cannot be replayed (${reason})`);
    }
    throw new ApiError(502, `Failed to replay dead-letter job '${cleanId}' (${reason})`);
  }

  await requireAudit({
    action: 'DLQ_JOB_REPLAYED',
    relatedRecord: cleanId,
    user: `${actor.name} (${actor.userCode})`,
    role: actor.role,
    description: `Replayed dead-letter job ${cleanId} to queue '${result.queueName}' (new jobId: ${result.newJobId})`
  });

  return {
    dlqJobId: cleanId,
    replayed: true,
    replayedJobId: result.newJobId,
    queueName: result.queueName
  };
};

const redactDlqPayload = (data) => {
  if (!data || typeof data !== 'object') return {};
  const safe = {};
  for (const [k, v] of Object.entries(data)) {
    if (/email|password|token|secret|coord|phone|address/i.test(k)) continue;
    safe[k] = v;
  }
  return safe;
};

const getDlqJobs = async ({ page = 1, limit = 20, queue = null } = {}, actor) => {
  assertAdminActor(actor);
  const parsedPage = Math.max(1, Number(page) || 1);
  const parsedLimit = Math.min(50, Math.max(1, Number(limit) || 20));

  try {
    const rawJobs = await Promise.race([
      deadLetter.listDeadLetterJobs(100),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DLQ lookup timeout')), 2000))
    ]);

    const mapped = (Array.isArray(rawJobs) ? rawJobs : [])
      .map((j) => ({
        dlqJobId: j.id,
        originalQueue: j.data?.originalQueue || 'unknown',
        originalJobName: j.data?.originalJobName || j.name || 'unknown',
        originalJobId: j.data?.originalJobId || null,
        attemptsMade: j.data?.attemptsMade ?? j.attemptsMade ?? 0,
        failedReason: j.data?.failedReason || 'Unknown failure',
        failedAt: j.data?.failedAt || null,
        data: redactDlqPayload(j.data?.data)
      }))
      .filter((item) => !queue || item.originalQueue === queue);

    const total = mapped.length;
    const start = (parsedPage - 1) * parsedLimit;
    return {
      available: true,
      items: mapped.slice(start, start + parsedLimit),
      pagination: {
        page: parsedPage,
        limit: parsedLimit,
        total,
        totalPages: Math.max(1, Math.ceil(total / parsedLimit))
      }
    };
  } catch (err) {
    return {
      available: false,
      reason: err?.message || 'Dead-letter queue unavailable',
      items: [],
      pagination: {
        page: parsedPage,
        limit: parsedLimit,
        total: 0,
        totalPages: 1
      }
    };
  }
};

const getNotificationDeliveryReport = async ({ page = 1, limit = 20, status = null } = {}, actor) => {
  assertAdminActor(actor);
  const parsedPage = Math.max(1, Number(page) || 1);
  const parsedLimit = Math.min(50, Math.max(1, Number(limit) || 20));
  const skip = (parsedPage - 1) * parsedLimit;

  const filter = {};
  if (status && ['not_applicable', 'queued', 'sent', 'failed', 'skipped'].includes(status)) {
    filter['emailDelivery.status'] = status;
  }

  const [emailStatsRaw, outboxStatsRaw, items, total] = await Promise.all([
    Notification.aggregate([
      { $group: { _id: '$emailDelivery.status', count: { $sum: 1 } } }
    ]),
    NotificationOutbox.aggregate([
      { $group: { _id: '$status', count: { $sum: 1 } } }
    ]),
    Notification.find(filter)
      .select('_id type ticketNumber emailDelivery createdAt')
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parsedLimit)
      .lean(),
    Notification.countDocuments(filter)
  ]);

  const emailSummary = { not_applicable: 0, queued: 0, sent: 0, failed: 0, skipped: 0 };
  for (const row of emailStatsRaw) {
    if (row._id && emailSummary[row._id] !== undefined) {
      emailSummary[row._id] = row.count;
    }
  }

  const outboxSummary = { pending: 0, processing: 0, dispatched: 0, failed: 0 };
  for (const row of outboxStatsRaw) {
    if (row._id && outboxSummary[row._id] !== undefined) {
      outboxSummary[row._id] = row.count;
    }
  }

  return {
    emailSummary,
    outboxSummary,
    items,
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total,
      totalPages: Math.max(1, Math.ceil(total / parsedLimit))
    }
  };
};

module.exports = {
  getUsers,
  createUser,
  updateUser,
  suspendUser,
  reinstateUser,
  getModerationReports,
  decideModeration,
  getWardsWithStats,
  createWard,
  updateWard,
  deleteWard,
  updateDepartment,
  deleteDepartment,
  getCategories,
  createCategory,
  updateCategory,
  getSettings,
  updateSettings,
  getOverview,
  getSlaHealthReport,
  getDlqJobs,
  replayDlqJob,
  getNotificationDeliveryReport
};
