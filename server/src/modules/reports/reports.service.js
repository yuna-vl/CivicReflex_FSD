/**
 * src/modules/reports/reports.service.js
 * 
 * Purpose:
 * Business logic layer for Civic Reports.
 * Handles database operations, unique ID generation via counter,
 * geospatial transformations, search filtering, citizen verification,
 * and automatic grievance Ticket generation (starting at 9001).
 * Enforces system-controlled defaults (status="Reported", upvotes=0, verifiedCount=0).
 */

const Report = require('./report.model');
const Ticket = require('../tickets/ticket.model');
const { nextSequence } = require('../../utils/counter');
const { getEffectiveSlaSettings, computeInitialSlaFields } = require('../sla/sla.service');
const ApiError = require('../../utils/ApiError');
const { safeEmit } = require('../../utils/events');
const { parseBbox } = require('../../utils/bbox');
const { logAudit, appendAuditInSession, runInAuditTransaction } = require('../audit/audit.service');
const { detectWardByCoordinates } = require('../wards/wardDetection.service');
const { invalidateTickerCache } = require('../notices/notices.service');
const { enqueueOutboxEventInSession, deliverOutboxEventPostCommit } = require('../notifications/outbox.service');
const producers = require('../../queues/producers');
const env = require('../../config/env');
const mongoose = require('mongoose');

/**
 * Escapes regex special characters to prevent ReDoS and regex syntax errors
 * @param {string} text
 * @returns {string}
 */
const escapeRegex = (text) => {
  return text.replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');
};

/**
 * Creates a new report and automatically generates an associated grievance Ticket.
 * If creating the ticket fails, the report is rolled back (deleted).
 * Enforces server-managed fields so clients cannot tamper with status, upvotes, or timestamps.
 * 
 * @param {Object} reportData - Validated payload (sanitized by Zod)
 * @param {string} [idempotencyKey] - Client idempotency key taken strictly from header
 * @param {Object} [user] - Authenticated user creating the report
 * @returns {Promise<{ report: Object, isExisting: boolean }>}
 */
const createReport = async (reportData, idempotencyKey, user) => {
  const key = idempotencyKey && typeof idempotencyKey === 'string' ? idempotencyKey.trim() : undefined;

  // Check Category status if categories exist in DB (Part 4)
  const Category = mongoose.models.Category;
  if (Category) {
    const catCount = await Category.countDocuments();
    if (catCount > 0) {
      const activeCat = await Category.findOne({ name: reportData.category, status: 'Active' });
      if (!activeCat) {
        throw new ApiError(400, `Category '${reportData.category}' is invalid or inactive`);
      }
    }
  }

  // 1. Idempotency Check: return existing report if previously created with this key
  if (key) {
    const existing = await Report.findOne({ idempotencyKey: key });
    if (existing) {
      return { report: existing, isExisting: true };
    }
  }

  const now = new Date();
  const currentYear = now.getFullYear();

  // 2. Generate unique human-readable reportId (e.g. REP-2026-1001) and ticketNumber (e.g. CR-2026-9001)
  const [reportSeq, ticketSeq] = await Promise.all([
    nextSequence('reports', 1001),
    nextSequence('tickets', 9001)
  ]);
  const reportId = `REP-${currentYear}-${reportSeq}`;
  const ticketNumber = `CR-${currentYear}-${ticketSeq}`;

  // 3. Calculate SLA expected resolution date from active Settings
  const slaSettings = await getEffectiveSlaSettings();
  const initialSla = computeInitialSlaFields(reportData.severity || 'Medium', now, slaSettings);
  const expectedResolutionDate = initialSla.expectedResolutionDate;

  // 4. Prepare GeoJSON geometry if both latitude and longitude are supplied
  let geo;
  let wardMeta = {
    wardUid: null,
    wardNumber: 'Unassigned',
    corporationId: null,
    corporationName: 'Unassigned',
    division: null,
    subdivision: null,
    wardAssignmentStatus: 'unassigned'
  };

  if (
    typeof reportData.latitude === 'number' &&
    typeof reportData.longitude === 'number'
  ) {
    geo = {
      type: 'Point',
      coordinates: [reportData.longitude, reportData.latitude] // GeoJSON: [longitude, latitude]
    };
    const detected = await detectWardByCoordinates(reportData.latitude, reportData.longitude);
    wardMeta = {
      wardUid: detected.wardUid,
      wardNumber: detected.wardNumber,
      corporationId: detected.corporationId,
      corporationName: detected.corporationName,
      division: detected.division,
      subdivision: detected.subdivision,
      wardAssignmentStatus: detected.wardAssignmentStatus
    };
  }

  // Strip any client-supplied administrative/ward fields; server is authoritative
  const {
    wardNumber: _ignoredWardNumber,
    wardUid: _ignoredWardUid,
    corporationId: _ignoredCorpId,
    corporationName: _ignoredCorpName,
    division: _ignoredDivision,
    subdivision: _ignoredSubdivision,
    wardAssignmentStatus: _ignoredAssignStatus,
    ...safeClientFields
  } = reportData;

  // 5. Initial audit log entry
  const actionsTaken = [
    {
      timestamp: now,
      action:
        wardMeta.wardAssignmentStatus === 'assigned'
          ? `Grievance registered (GPS assigned to ${wardMeta.wardUid}, ${wardMeta.corporationName})`
          : `Grievance registered (Ward assignment: ${wardMeta.wardAssignmentStatus})`
    }
  ];

  // 6. Construct report document with strict server-enforced system fields
  const normalizedMedia = Array.isArray(safeClientFields.media) ? safeClientFields.media : [];
  const firstImage = normalizedMedia.find((m) => m.type === 'image');
  const resolvedPhotoUrl = safeClientFields.photoUrl || firstImage?.url || undefined;

  const newReport = new Report({
    ...safeClientFields,
    ...(resolvedPhotoUrl ? { photoUrl: resolvedPhotoUrl } : {}),
    ...(normalizedMedia.length > 0 ? { media: normalizedMedia } : {}),
    ...wardMeta,
    reportId,
    ticketNumber,
    geo,
    actionsTaken,
    status: 'Reported',
    upvotes: 0,
    verifiedCount: 0,
    verifiedBy: [],
    reportedAt: now,
    slaTargetDate: expectedResolutionDate,
    idempotencyKey: key || undefined,
    createdBy: user ? user.userCode : undefined
  });

  const timeline = [
    {
      stage: 'Registered',
      title: 'Grievance Registered',
      description: 'Ticket automatically created from citizen report',
      date: now,
      completed: true,
      officer: null
    },
    {
      stage: 'Assigned',
      title: 'Department Assignment',
      description: 'Pending verification and assignment to field officer',
      date: null,
      completed: false,
      officer: null
    },
    {
      stage: 'Field Inspection',
      title: 'Site Inspection',
      description: 'On-site assessment by field engineer',
      date: null,
      completed: false,
      officer: null
    },
    {
      stage: 'Execution',
      title: 'Work in Progress',
      description: 'Corrective repair or cleanup operation',
      date: null,
      completed: false,
      officer: null
    },
    {
      stage: 'Verification',
      title: 'Authority Verification',
      description: 'Quality and completion check',
      date: null,
      completed: false,
      officer: null
    },
    {
      stage: 'Closure',
      title: 'Ticket Closure',
      description: 'Citizen confirmation and final resolution',
      date: null,
      completed: false,
      officer: null
    }
  ];

  const newTicket = new Ticket({
    ticketNumber,
    reportIds: [reportId],
    source: 'manual',
    currentStatus: 'Reported',
    urgencyLevel: reportData.severity || 'Medium',
    ward: wardMeta.wardNumber,
    wardUid: wardMeta.wardUid,
    corporationId: wardMeta.corporationId,
    corporationName: wardMeta.corporationName,
    division: wardMeta.division,
    subdivision: wardMeta.subdivision,
    wardAssignmentStatus: wardMeta.wardAssignmentStatus,
    category: reportData.category,
    issueType: reportData.subcategory || reportData.category || '',
    subject: reportData.title,
    address: reportData.location || '',
    submissionDate: now,
    expectedResolutionDate,
    slaWindowStartAt: initialSla.slaWindowStartAt,
    slaDurationHours: initialSla.slaDurationHours,
    assignmentDeadlineAt: initialSla.assignmentDeadlineAt,
    priorityScore: 0,
    createdBy: user ? user.userCode : undefined,
    timeline
  });

  const reporterId = user?._id || user?.id || user?.userCode || null;
  const outboxKey = reporterId ? `report_submitted:${reportId}` : null;

  const savedReport = await runInAuditTransaction(async (session) => {
    const persistedReport = await newReport.save({ session });
    await newTicket.save({ session });

    await appendAuditInSession(session, {
      action: 'GRIEVANCE_LODGED',
      relatedRecord: persistedReport.reportId,
      user: user ? `${user.name} (${user.userCode})` : 'System',
      role: user ? user.role : 'citizen',
      description: `Grievance registered: "${persistedReport.title}" (${persistedReport.ticketNumber})`
    });

    if (reporterId && outboxKey) {
      await enqueueOutboxEventInSession(session, {
        eventType: 'report_submitted',
        report: {
          ...persistedReport.toObject(),
          reportNumber: persistedReport.reportId,
          reporterId
        },
        ticket: {
          ticketNumber,
          reporterId,
          category: persistedReport.category,
          ward: persistedReport.wardNumber,
          isAnonymous: persistedReport.isAnonymous
        },
        extra: { eventKeyPrefix: outboxKey },
        idempotencyKey: outboxKey
      });
    }

    return persistedReport;
  });

  invalidateTickerCache().catch(() => {});

  // Announce report creation event
  safeEmit('report.created', {
    reportId: savedReport.reportId,
    ticketNumber
  });

  if (outboxKey) {
    try {
      await deliverOutboxEventPostCommit(outboxKey);
    } catch (notifErr) {
      console.error('[reports.service] Non-blocking report_submitted notification failed:', notifErr.message);
    }
  }

  if (env.duplicateDetectionEnabled && env.duplicateWorkerEnabled) {
    try {
      await producers.enqueueDuplicateCheck(savedReport.reportId);
    } catch (dupErr) {
      console.warn('[reports.service] Non-blocking duplicate-check enqueue failed:', dupErr.message);
    }
  }

  return { report: savedReport, isExisting: false };
};

// Helper functions for cursor pagination
const encodeReportCursor = (item) => {
  if (!item) return null;
  const dateStr = item.reportedAt instanceof Date
    ? item.reportedAt.toISOString()
    : new Date(item.reportedAt || item.createdAt).toISOString();
  const idStr = item._id ? item._id.toString() : '';
  return Buffer.from(`${dateStr}|${idStr}`).toString('base64');
};

const decodeReportCursor = (cursorStr) => {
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

// Optimized field projection for list queries
const REPORT_LIST_PROJECTION = {
  reportId: 1,
  ticketNumber: 1,
  type: 1,
  title: 1,
  category: 1,
  subcategory: 1,
  location: 1,
  zone: 1,
  wardUid: 1,
  corporationId: 1,
  corporationName: 1,
  division: 1,
  subdivision: 1,
  wardAssignmentStatus: 1,
  legacyWard: 1,
  wardNumber: 1,
  landmark: 1,
  geo: 1,
  photoUrl: 1,
  media: 1,
  status: 1,
  severity: 1,
  upvotes: 1,
  verifiedCount: 1,
  isAnonymous: 1,
  timeOfDay: 1,
  reportedAt: 1,
  assignedDepartment: 1,
  assignedOfficer: 1,
  slaTargetDate: 1,
  createdBy: 1,
  isFlagged: 1,
  moderationStatus: 1,
  createdAt: 1,
  updatedAt: 1
};

/**
 * Queries reports with filters, text search, cursor/page pagination, and lean projections
 * @param {Object} queryParams
 * @param {boolean} [isAuthority=false]
 * @returns {Promise<{ items: Array, nextCursor: string|null, page: number, limit: number, total: number }>}
 */
const getReports = async (queryParams, isAuthority = false) => {
  const {
    wardNumber,
    wardUid,
    corporationId,
    division,
    subdivision,
    wardAssignmentStatus,
    type,
    category,
    status,
    timeOfDay,
    search,
    bbox,
    cursor,
    page: rawPage,
    limit: rawLimit
  } = queryParams;

  // Sanitize pagination inputs (limit capped at 50)
  const parsedLimit = parseInt(rawLimit, 10);
  const limit = !isNaN(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 50) : 20;

  // Build base MongoDB query filter (coerce to string to prevent MongoDB operator injection)
  const filter = {};

  if (typeof wardNumber === 'string' && wardNumber.trim()) filter.wardNumber = wardNumber.trim();
  if (typeof wardUid === 'string' && wardUid.trim()) filter.wardUid = wardUid.trim();
  if (typeof corporationId === 'string' && corporationId.trim()) {
    const cid = Number(corporationId);
    if (Number.isFinite(cid)) filter.corporationId = cid;
  }
  if (typeof division === 'string' && division.trim()) filter.division = division.trim();
  if (typeof subdivision === 'string' && subdivision.trim()) filter.subdivision = subdivision.trim();
  if (typeof wardAssignmentStatus === 'string' && wardAssignmentStatus.trim()) {
    filter.wardAssignmentStatus = wardAssignmentStatus.trim();
  }
  if (typeof type === 'string' && type.trim()) filter.type = type.trim();
  if (typeof category === 'string' && category.trim()) filter.category = category.trim();
  if (typeof status === 'string' && status.trim()) filter.status = status.trim();
  if (typeof timeOfDay === 'string' && timeOfDay.trim()) filter.timeOfDay = timeOfDay.trim();

  // Geospatial bounding box filter (west,south,east,north)
  if (typeof bbox !== 'undefined') {
    const { error, geoFilter } = parseBbox(bbox);
    if (error) {
      throw new ApiError(400, error);
    }
    filter.geo = geoFilter;
  }

  // Text search on title or description (case-insensitive, regex-escaped)
  if (search && search.trim() !== '') {
    const safeRegex = new RegExp(escapeRegex(search.trim()), 'i');
    filter.$or = [{ title: safeRegex }, { description: safeRegex }];
  }

  // Cursor pagination evaluation
  let queryFilter = filter;
  let useCursor = false;

  if (cursor) {
    const decoded = decodeReportCursor(cursor);
    if (decoded && mongoose.Types.ObjectId.isValid(decoded.id)) {
      useCursor = true;
      const cursorCondition = {
        $or: [
          { reportedAt: { $lt: decoded.date } },
          { reportedAt: decoded.date, _id: { $lt: new mongoose.Types.ObjectId(decoded.id) } }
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

  // Execute lean query with projection and count in parallel
  const [rawItems, total] = await Promise.all([
    Report.find(queryFilter)
      .select(REPORT_LIST_PROJECTION)
      .sort({ reportedAt: -1, _id: -1 })
      .skip(skip)
      .limit(limit + 1)
      .lean(),
    Report.countDocuments(filter)
  ]);

  const hasNextPage = rawItems.length > limit;
  const itemsSlice = hasNextPage ? rawItems.slice(0, limit) : rawItems;
  const nextCursor = hasNextPage ? encodeReportCursor(itemsSlice[itemsSlice.length - 1]) : null;

  // Apply privacy redaction rules on plain objects
  const formattedItems = itemsSlice.map((doc) => {
    const item = { ...doc, id: doc.reportId };
    delete item.__v;
    delete item.idempotencyKey;
    delete item.verifiedBy;

    if (!isAuthority) {
      if (item.type === 'experience' && item.isAnonymous) {
        item.createdBy = '[Protected]';
        if (item.geo && Array.isArray(item.geo.coordinates)) {
          item.geo = {
            ...item.geo,
            coordinates: item.geo.coordinates.map((c) =>
              typeof c === 'number' ? Math.round(c * 100) / 100 : c
            )
          };
        }
      }
    }

    return item;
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
 * Finds a single report by its unique reportId
 * @param {string} reportId
 * @param {boolean} [isAuthority=false]
 * @returns {Promise<Object>}
 */
const getReportById = async (reportId, isAuthority = false) => {
  const report = await Report.findOne({ reportId });
  if (!report) {
    throw new ApiError(404, `Report with ID '${reportId}' not found`);
  }
  return isAuthority ? report.toJSON({ isAuthority: true }) : report;
};

/**
 * Marks a report as flagged for moderation atomically with audit logging.
 * Prevents duplicate flagging by the same user and never alters verifiedBy/verifiedCount/status.
 * @param {string} reportId
 * @param {string} reason
 * @param {Object} user
 * @returns {Promise<Object>}
 */
const flagReport = async (reportId, reason, user) => {
  if (!user || !user.userCode) {
    throw new ApiError(401, 'Authentication is required to flag a report');
  }

  return runInAuditTransaction(async (session) => {
    const existing = await Report.findOne({ reportId }).session(session);
    if (!existing) {
      throw new ApiError(404, `Report with ID '${reportId}' not found`);
    }

    if (Array.isArray(existing.flaggedBy) && existing.flaggedBy.includes(user.userCode)) {
      throw new ApiError(409, 'You have already flagged this report for moderation review');
    }

    const updated = await Report.findOneAndUpdate(
      { reportId, flaggedBy: { $ne: user.userCode } },
      {
        $set: {
          isFlagged: true,
          flagReason: reason,
          moderationStatus: 'Pending'
        },
        $push: {
          flaggedBy: user.userCode,
          moderationHistory: {
            action: 'flagged',
            by: `${user.name} (${user.userCode})`,
            reason,
            at: new Date()
          }
        }
      },
      { new: true, session }
    );

    if (!updated) {
      throw new ApiError(409, 'You have already flagged this report for moderation review');
    }

    await appendAuditInSession(session, {
      action: 'REPORT_FLAGGED',
      relatedRecord: updated.reportId,
      user: `${user.name} (${user.userCode})`,
      role: user.role,
      description: `Report ${updated.reportId} flagged for moderation review: ${reason}`
    });

    return updated;
  });
};

/**
 * Verifies a report on behalf of a citizen user (atomic, one verification per user).
 * Uses atomic findOneAndUpdate with $ne query check and $push / $inc to prevent race conditions.
 * 
 * @param {string} reportId - The unique reportId
 * @param {string} userId - User identifier
 * @returns {Promise<Object>} - Updated report document
 */
const verifyReport = async (reportId, userId) => {
  // 1. Atomic update + transactional outbox inside MongoDB session
  let updatedReport = null;
  let verifyOutboxKey = null;
  const session = await mongoose.startSession();
  try {
    await session.withTransaction(async () => {
      updatedReport = await Report.findOneAndUpdate(
        {
          reportId,
          verifiedBy: { $ne: userId }
        },
        {
          $push: {
            verifiedBy: userId,
            actionsTaken: {
              timestamp: new Date(),
              action: 'Verified by a citizen'
            }
          },
          $inc: { verifiedCount: 1 }
        },
        { new: true, session }
      );

      if (updatedReport) {
        const reporterId = updatedReport.reporterId || updatedReport.createdBy || null;
        if (reporterId) {
          verifyOutboxKey = `report_verified:${updatedReport.reportId}:${updatedReport.verifiedCount}`;
          await enqueueOutboxEventInSession(session, {
            eventType: 'report_verified',
            report: {
              ...updatedReport.toObject(),
              reportNumber: updatedReport.reportId,
              reporterId
            },
            ticket: updatedReport.ticketNumber
              ? {
                  ticketNumber: updatedReport.ticketNumber,
                  reporterId,
                  category: updatedReport.category,
                  ward: updatedReport.wardNumber,
                  isAnonymous: updatedReport.isAnonymous
                }
              : null,
            extra: { eventKeyPrefix: verifyOutboxKey },
            idempotencyKey: verifyOutboxKey
          });
        }
      }
    });
  } finally {
    await session.endSession();
  }

  if (updatedReport) {
    safeEmit('report.verified', {
      reportId: updatedReport.reportId,
      userId,
      verifiedCount: updatedReport.verifiedCount
    });
    if (verifyOutboxKey) {
      try {
        await deliverOutboxEventPostCommit(verifyOutboxKey);
      } catch (notifErr) {
        console.error('[reports.service] Non-blocking report_verified notification failed:', notifErr.message);
      }
    }
    return updatedReport;
  }

  // 2. If update didn't match, determine if report doesn't exist (404) or user already verified (409)
  const reportExists = await Report.exists({ reportId });
  if (!reportExists) {
    throw new ApiError(404, `Report with ID '${reportId}' not found`);
  }

  throw new ApiError(409, 'You have already verified this report');
};

const getPublicStats = async () => {
  const baseFilter = {
    isSeed: { $ne: true },
    canonicalReportId: null,
    status: { $nin: ['Rejected by Moderation', 'Duplicate'] }
  };

  const [totalReports, resolvedReports, blindSpotReports, avgAgg] = await Promise.all([
    Report.countDocuments(baseFilter),
    Report.countDocuments({
      ...baseFilter,
      status: { $in: ['Resolved', 'Citizen-Confirmed'] }
    }),
    Report.countDocuments({
      ...baseFilter,
      $or: [
        { type: 'experience' },
        { category: { $in: ['Streetlight Issues', 'Streetlights', 'Footpath and Accessibility', 'Footpath & Accessibility', 'Public Safety'] } }
      ]
    }),
    Ticket.aggregate([
      {
        $match: {
          currentStatus: { $in: ['Resolved', 'Citizen-Confirmed'] },
          resolvedAt: { $ne: null },
          submissionDate: { $ne: null }
        }
      },
      {
        $project: {
          hours: {
            $divide: [{ $subtract: ['$resolvedAt', '$submissionDate'] }, 3600000]
          }
        }
      },
      { $group: { _id: null, avgHours: { $avg: '$hours' } } }
    ])
  ]);

  let slaTargets = null;
  try {
    slaTargets = await getEffectiveSlaSettings();
  } catch {
    slaTargets = null;
  }

  const pendingReports = Math.max(0, totalReports - resolvedReports);
  const resolutionRate = totalReports > 0
    ? Number(((resolvedReports / totalReports) * 100).toFixed(1))
    : null;
  const avgResolutionHours = avgAgg[0] && typeof avgAgg[0].avgHours === 'number'
    ? Math.round(avgAgg[0].avgHours * 10) / 10
    : null;

  return {
    totalReports,
    resolvedReports,
    pendingReports,
    blindSpotReports,
    resolutionRate,
    avgResolutionHours,
    slaTargets
  };
};

module.exports = {
  createReport,
  getPublicStats,
  getReports,
  getReportById,
  verifyReport,
  flagReport
};
