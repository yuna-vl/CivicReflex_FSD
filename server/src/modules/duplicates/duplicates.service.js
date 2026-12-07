/**
 * src/modules/duplicates/duplicates.service.js
 *
 * Phase 3: Deterministic Geospatial Duplicate Detection & Authority-Controlled Merge Engine.
 * - Uses MongoDB 2dsphere $geoNear queries on Report.geo
 * - Enforces configurable radius (30-50m, default 50m) & recent window (default 30 days)
 * - Never auto-merges or deletes records
 * - Enforces service-layer RBAC for merge/unmerge/history operations
 * - Commits merge/unmerge mutations + MergeRecord + AuditLog atomically via runInAuditTransaction
 */

const Report = require('../reports/report.model');
const Ticket = require('../tickets/ticket.model');
const MergeRecord = require('./mergeRecord.model');
const ApiError = require('../../utils/ApiError');
const env = require('../../config/env');
const logger = require('../../config/logger');
const { nextSequence } = require('../../utils/counter');
const { appendAuditInSession, runInAuditTransaction } = require('../audit/audit.service');
const { enqueueOutboxEventInSession, deliverOutboxEventPostCommit } = require('../notifications/outbox.service');
const { acquireLease, releaseLease } = require('../workers/distributedLock.model');
const producers = require('../../queues/producers');
const { duplicateDetectionQueue } = require('../../queues/queueDefinitions');

const ALLOWED_MERGE_ROLES = new Set(['authority', 'admin']);
const INELIGIBLE_STATUSES = [
  'Resolved',
  'Citizen-Confirmed',
  'Rejected by Moderation',
  'Duplicate'
];

const assertAuthorityActor = (actor) => {
  if (!actor || !ALLOWED_MERGE_ROLES.has(actor.role)) {
    throw new ApiError(403, 'Only authorized municipal authority or admin roles can perform duplicate merge operations');
  }
};

const clampRadiusMeters = (value) => {
  const num = Number(value);
  if (!Number.isFinite(num)) return env.duplicateRadiusMeters;
  return Math.min(50, Math.max(30, num));
};

const sanitizeCandidate = (doc) => ({
  reportId: doc.reportId,
  ticketNumber: doc.ticketNumber || null,
  category: doc.category,
  ward: doc.wardNumber || 'Unassigned',
  location: doc.isAnonymous ? (doc.wardNumber || 'Unassigned') : (doc.location || doc.wardNumber || 'Unassigned'),
  status: doc.status,
  reportedAt: doc.reportedAt,
  summary: typeof doc.title === 'string' ? doc.title.slice(0, 140) : '',
  distanceMeters: typeof doc.distanceMeters === 'number' ? Math.round(doc.distanceMeters * 10) / 10 : null
});

/**
 * Deterministic geospatial duplicate candidate discovery.
 * Returns candidates only; never auto-merges or blocks submission.
 */
const findDuplicateCandidates = async ({
  longitude,
  latitude,
  category,
  excludeReportId = null,
  radiusMeters,
  windowDays
} = {}) => {
  const effectiveRadius = clampRadiusMeters(radiusMeters);
  const effectiveWindowDays = Math.max(1, Number(windowDays ?? env.duplicateWindowDays) || 30);

  if (!env.duplicateDetectionEnabled) {
    return {
      enabled: false,
      radiusMeters: effectiveRadius,
      windowDays: effectiveWindowDays,
      candidates: []
    };
  }

  const lon = Number(longitude);
  const lat = Number(latitude);
  if (!Number.isFinite(lon) || !Number.isFinite(lat) || !category) {
    return {
      enabled: true,
      radiusMeters: effectiveRadius,
      windowDays: effectiveWindowDays,
      candidates: []
    };
  }

  const sinceDate = new Date(Date.now() - effectiveWindowDays * 24 * 60 * 60 * 1000);
  const query = {
    category: String(category).trim(),
    status: { $nin: INELIGIBLE_STATUSES },
    canonicalReportId: null,
    isSeed: { $ne: true },
    reportedAt: { $gte: sinceDate }
  };

  if (excludeReportId) {
    query.reportId = { $ne: String(excludeReportId).trim() };
  }

  const rawCandidates = await Report.aggregate([
    {
      $geoNear: {
        near: { type: 'Point', coordinates: [lon, lat] },
        distanceField: 'distanceMeters',
        maxDistance: effectiveRadius,
        spherical: true,
        query
      }
    },
    { $limit: 20 },
    {
      $project: {
        _id: 0,
        reportId: 1,
        ticketNumber: 1,
        category: 1,
        wardNumber: 1,
        location: 1,
        status: 1,
        reportedAt: 1,
        title: 1,
        isAnonymous: 1,
        distanceMeters: 1
      }
    }
  ]);

  return {
    enabled: true,
    radiusMeters: effectiveRadius,
    windowDays: effectiveWindowDays,
    candidates: rawCandidates.map(sanitizeCandidate)
  };
};

/**
 * Retrieve duplicate candidates and merge history for a specific report (authority/admin only).
 */
const getDuplicateDetails = async (reportId, actor) => {
  assertAuthorityActor(actor);

  const report = await Report.findOne({ reportId: String(reportId).trim() }).lean();
  if (!report) {
    throw new ApiError(404, `Report '${reportId}' not found`);
  }

  let detection = {
    enabled: env.duplicateDetectionEnabled,
    radiusMeters: env.duplicateRadiusMeters,
    windowDays: env.duplicateWindowDays,
    candidates: []
  };

  if (
    report.geo &&
    Array.isArray(report.geo.coordinates) &&
    report.geo.coordinates.length === 2
  ) {
    detection = await findDuplicateCandidates({
      longitude: report.geo.coordinates[0],
      latitude: report.geo.coordinates[1],
      category: report.category,
      excludeReportId: report.reportId
    });
  }

  const mergeHistory = await MergeRecord.find({
    $or: [{ canonicalReportId: report.reportId }, { duplicateReportId: report.reportId }]
  })
    .sort({ mergedAt: -1 })
    .lean();

  return {
    report: {
      reportId: report.reportId,
      ticketNumber: report.ticketNumber || null,
      category: report.category,
      status: report.status,
      ward: report.wardNumber || 'Unassigned',
      canonicalReportId: report.canonicalReportId || null,
      mergedIntoTicketNumber: report.mergedIntoTicketNumber || null,
      mergedAt: report.mergedAt || null,
      mergedBy: report.mergedBy || null
    },
    detection,
    mergeHistory
  };
};

/**
 * Authority-controlled transactional merge of duplicateReportId into canonicalReportId.
 */
const mergeDuplicateReport = async ({ canonicalReportId, duplicateReportId, reason }, actor) => {
  assertAuthorityActor(actor);

  const canonicalId = String(canonicalReportId || '').trim();
  const duplicateId = String(duplicateReportId || '').trim();
  const cleanReason = String(reason || '').trim();

  if (!canonicalId || !duplicateId) {
    throw new ApiError(400, 'Both canonicalReportId and duplicateReportId are required');
  }
  if (canonicalId === duplicateId) {
    throw new ApiError(400, 'Cannot merge a report into itself');
  }
  if (!cleanReason) {
    throw new ApiError(400, 'A reason is required to merge duplicate reports');
  }

  const now = new Date();
  const actorLabel = `${actor.name} (${actor.userCode})`;

  const txResult = await runInAuditTransaction(async (session) => {
    const [canonicalReport, duplicateReport] = await Promise.all([
      Report.findOne({ reportId: canonicalId }).session(session),
      Report.findOne({ reportId: duplicateId }).session(session)
    ]);

    if (!canonicalReport) {
      throw new ApiError(404, `Canonical report '${canonicalId}' not found`);
    }
    if (!duplicateReport) {
      throw new ApiError(404, `Duplicate report '${duplicateId}' not found`);
    }

    // Prevent circular or conflicting merges
    if (canonicalReport.status === 'Duplicate' || canonicalReport.canonicalReportId) {
      throw new ApiError(
        409,
        `Canonical report '${canonicalId}' is already merged into '${canonicalReport.canonicalReportId || 'another report'}'`
      );
    }
    if (['Resolved', 'Citizen-Confirmed', 'Rejected by Moderation'].includes(canonicalReport.status)) {
      throw new ApiError(
        400,
        `Canonical report '${canonicalId}' is in ineligible status '${canonicalReport.status}'`
      );
    }
    if (duplicateReport.status === 'Duplicate' || duplicateReport.canonicalReportId) {
      throw new ApiError(
        409,
        `Report '${duplicateId}' is already merged into '${duplicateReport.canonicalReportId || 'another report'}'`
      );
    }
    if (['Resolved', 'Citizen-Confirmed', 'Rejected by Moderation'].includes(duplicateReport.status)) {
      throw new ApiError(
        400,
        `Duplicate report '${duplicateId}' is in ineligible status '${duplicateReport.status}'`
      );
    }

    const canonicalTicket = canonicalReport.ticketNumber
      ? await Ticket.findOne({ ticketNumber: canonicalReport.ticketNumber }).session(session)
      : null;
    const duplicateTicket = duplicateReport.ticketNumber
      ? await Ticket.findOne({ ticketNumber: duplicateReport.ticketNumber }).session(session)
      : null;

    const prevReportStatus = duplicateReport.status;
    const prevModerationStatus = duplicateReport.moderationStatus || 'None';
    const prevTicketStatus = duplicateTicket ? duplicateTicket.currentStatus : null;

    // Conditional atomic update on duplicateReport
    const updatedDuplicate = await Report.findOneAndUpdate(
      {
        _id: duplicateReport._id,
        canonicalReportId: null,
        status: { $nin: INELIGIBLE_STATUSES }
      },
      {
        $set: {
          status: 'Duplicate',
          moderationStatus: 'Duplicate',
          canonicalReportId: canonicalReport.reportId,
          mergedIntoTicketNumber: canonicalReport.ticketNumber || null,
          mergedAt: now,
          mergedBy: actorLabel
        },
        $push: {
          actionsTaken: {
            timestamp: now,
            action: `Merged as duplicate of ${canonicalReport.reportId} by ${actorLabel}: ${cleanReason}`
          },
          moderationHistory: {
            action: 'duplicate',
            by: actorLabel,
            reason: cleanReason,
            duplicateOf: canonicalReport.ticketNumber || canonicalReport.reportId,
            at: now
          }
        }
      },
      { new: true, session }
    );

    if (!updatedDuplicate) {
      throw new ApiError(409, `Concurrent merge conflict on report '${duplicateId}'`);
    }

    if (canonicalTicket) {
      const addToSet = { reportIds: duplicateReport.reportId };
      if (duplicateTicket && duplicateTicket.ticketNumber !== canonicalTicket.ticketNumber) {
        addToSet.mergedTicketNumbers = duplicateTicket.ticketNumber;
      }
      await Ticket.updateOne(
        { _id: canonicalTicket._id },
        {
          $addToSet: addToSet,
          $push: {
            timeline: {
              stage: 'Merge',
              title: 'Duplicate Report Merged',
              description: `Merged ${duplicateReport.reportId} into canonical ticket ${canonicalTicket.ticketNumber}: ${cleanReason}`,
              date: now,
              completed: true,
              officer: actor.name
            }
          }
        },
        { session }
      );
    }

    if (duplicateTicket && (!canonicalTicket || duplicateTicket.ticketNumber !== canonicalTicket.ticketNumber)) {
      await Ticket.updateOne(
        { _id: duplicateTicket._id },
        {
          $set: {
            currentStatus: 'Duplicate',
            canonicalTicketNumber: canonicalTicket ? canonicalTicket.ticketNumber : null,
            mergedAt: now,
            mergedBy: actorLabel
          },
          $push: {
            timeline: {
              stage: 'Merge',
              title: 'Merged into Canonical Ticket',
              description: `Merged into ${canonicalTicket ? canonicalTicket.ticketNumber : canonicalReport.reportId}: ${cleanReason}`,
              date: now,
              completed: true,
              officer: actor.name
            }
          }
        },
        { session }
      );
    }

    const seq = await nextSequence('mergeId', session);
    const mergeId = `MRG-${now.getUTCFullYear()}-${seq}`;

    const [mergeRecord] = await MergeRecord.create(
      [
        {
          mergeId,
          canonicalReportId: canonicalReport.reportId,
          canonicalTicketNumber: canonicalReport.ticketNumber || null,
          duplicateReportId: duplicateReport.reportId,
          duplicateTicketNumber: duplicateReport.ticketNumber || null,
          status: 'active',
          reason: cleanReason,
          actor: {
            userCode: actor.userCode,
            name: actor.name,
            role: actor.role
          },
          mergedAt: now,
          previousDuplicateReportStatus: prevReportStatus,
          previousDuplicateModerationStatus: prevModerationStatus,
          previousDuplicateTicketStatus: prevTicketStatus
        }
      ],
      { session }
    );

    await appendAuditInSession(session, {
      action: 'DUPLICATE_MERGED',
      relatedRecord: duplicateReport.reportId,
      user: actorLabel,
      role: actor.role,
      description: `Merged duplicate report ${duplicateReport.reportId} into canonical ${canonicalReport.reportId}: ${cleanReason}`
    });

    if (updatedDuplicate.createdBy) {
      const outboxKey = `duplicate_merged:${mergeRecord.mergeId}`;
      await enqueueOutboxEventInSession(session, {
        eventType: 'duplicate_merged',
        report: {
          ...updatedDuplicate.toObject(),
          reportNumber: updatedDuplicate.reportId,
          reporterId: updatedDuplicate.createdBy
        },
        ticket: updatedDuplicate.ticketNumber
          ? {
              ticketNumber: updatedDuplicate.ticketNumber,
              reporterId: updatedDuplicate.createdBy,
              category: updatedDuplicate.category,
              ward: updatedDuplicate.wardNumber,
              isAnonymous: updatedDuplicate.isAnonymous
            }
          : null,
        extra: {
          canonicalReportId: canonicalReport.reportId,
          eventKeyPrefix: outboxKey
        },
        idempotencyKey: outboxKey
      });
    }

    return { mergeRecord, updatedDuplicate, canonicalReport };
  });

  // Non-blocking idempotent notification post-commit via single outbox delivery path
  try {
    const reporterId = txResult.updatedDuplicate.createdBy || null;
    if (reporterId) {
      await deliverOutboxEventPostCommit(`duplicate_merged:${txResult.mergeRecord.mergeId}`);
    }
  } catch (notifErr) {
    logger.error(
      { err: notifErr, mergeId: txResult.mergeRecord.mergeId },
      '[Duplicates] Non-blocking duplicate_merged notification failed'
    );
  }

  return txResult.mergeRecord;
};

/**
 * Authority-controlled reversible unmerge operation.
 */
const unmergeDuplicateReport = async ({ mergeId, reason }, actor) => {
  assertAuthorityActor(actor);

  const cleanMergeId = String(mergeId || '').trim();
  const cleanReason = String(reason || '').trim();
  if (!cleanMergeId) {
    throw new ApiError(400, 'mergeId is required');
  }
  if (!cleanReason) {
    throw new ApiError(400, 'A reason is required to reverse a merge');
  }

  const now = new Date();
  const actorLabel = `${actor.name} (${actor.userCode})`;

  const txResult = await runInAuditTransaction(async (session) => {
    const mergeRecord = await MergeRecord.findOne({ mergeId: cleanMergeId }).session(session);
    if (!mergeRecord) {
      throw new ApiError(404, `Merge record '${cleanMergeId}' not found`);
    }
    if (mergeRecord.status === 'reversed') {
      throw new ApiError(409, `Merge '${cleanMergeId}' has already been reversed`);
    }

    const duplicateReport = await Report.findOne({
      reportId: mergeRecord.duplicateReportId
    }).session(session);
    if (!duplicateReport) {
      throw new ApiError(404, `Duplicate report '${mergeRecord.duplicateReportId}' not found`);
    }
    if (duplicateReport.canonicalReportId !== mergeRecord.canonicalReportId) {
      throw new ApiError(
        409,
        `Cannot reverse merge '${cleanMergeId}': report canonical reference was subsequently modified`
      );
    }

    const canonicalTicket = mergeRecord.canonicalTicketNumber
      ? await Ticket.findOne({ ticketNumber: mergeRecord.canonicalTicketNumber }).session(session)
      : null;

    if (canonicalTicket && canonicalTicket.currentStatus === 'Citizen-Confirmed') {
      throw new ApiError(
        409,
        `Cannot reverse merge '${cleanMergeId}': canonical ticket '${canonicalTicket.ticketNumber}' is already Citizen-Confirmed`
      );
    }

    const updatedMerge = await MergeRecord.findOneAndUpdate(
      { _id: mergeRecord._id, status: 'active' },
      {
        $set: {
          status: 'reversed',
          reversedAt: now,
          reversedBy: {
            userCode: actor.userCode,
            name: actor.name,
            role: actor.role
          },
          reverseReason: cleanReason
        }
      },
      { new: true, session }
    );

    if (!updatedMerge) {
      throw new ApiError(409, `Concurrent reversal conflict on merge '${cleanMergeId}'`);
    }

    const restoredReport = await Report.findOneAndUpdate(
      { _id: duplicateReport._id },
      {
        $set: {
          status: mergeRecord.previousDuplicateReportStatus || 'Reported',
          moderationStatus: mergeRecord.previousDuplicateModerationStatus || 'None',
          canonicalReportId: null,
          mergedIntoTicketNumber: null,
          mergedAt: null,
          mergedBy: null
        },
        $push: {
          actionsTaken: {
            timestamp: now,
            action: `Unmerged from ${mergeRecord.canonicalReportId} (${cleanMergeId}) by ${actorLabel}: ${cleanReason}`
          }
        }
      },
      { new: true, session }
    );

    if (canonicalTicket) {
      const pullUpdate = { reportIds: mergeRecord.duplicateReportId };
      if (mergeRecord.duplicateTicketNumber) {
        pullUpdate.mergedTicketNumbers = mergeRecord.duplicateTicketNumber;
      }
      await Ticket.updateOne(
        { _id: canonicalTicket._id },
        {
          $pull: pullUpdate,
          $push: {
            timeline: {
              stage: 'Merge',
              title: 'Duplicate Merge Reversed',
              description: `Unmerged ${mergeRecord.duplicateReportId} (${cleanMergeId}): ${cleanReason}`,
              date: now,
              completed: true,
              officer: actor.name
            }
          }
        },
        { session }
      );
    }

    if (mergeRecord.duplicateTicketNumber) {
      await Ticket.updateOne(
        { ticketNumber: mergeRecord.duplicateTicketNumber },
        {
          $set: {
            currentStatus: mergeRecord.previousDuplicateTicketStatus || 'Reported',
            canonicalTicketNumber: null,
            mergedAt: null,
            mergedBy: null
          },
          $push: {
            timeline: {
              stage: 'Merge',
              title: 'Merge Reversed',
              description: `Restored from ${mergeRecord.canonicalTicketNumber || mergeRecord.canonicalReportId}: ${cleanReason}`,
              date: now,
              completed: true,
              officer: actor.name
            }
          }
        },
        { session }
      );
    }

    await appendAuditInSession(session, {
      action: 'DUPLICATE_UNMERGED',
      relatedRecord: mergeRecord.duplicateReportId,
      user: actorLabel,
      role: actor.role,
      description: `Reversed merge ${cleanMergeId} (${mergeRecord.duplicateReportId} from ${mergeRecord.canonicalReportId}): ${cleanReason}`
    });

    if (restoredReport.createdBy) {
      const outboxKey = `duplicate_unmerged:${updatedMerge.mergeId}`;
      await enqueueOutboxEventInSession(session, {
        eventType: 'duplicate_unmerged',
        report: {
          ...restoredReport.toObject(),
          reportNumber: restoredReport.reportId,
          reporterId: restoredReport.createdBy
        },
        ticket: restoredReport.ticketNumber
          ? {
              ticketNumber: restoredReport.ticketNumber,
              reporterId: restoredReport.createdBy,
              category: restoredReport.category,
              ward: restoredReport.wardNumber,
              isAnonymous: restoredReport.isAnonymous
            }
          : null,
        extra: { eventKeyPrefix: outboxKey },
        idempotencyKey: outboxKey
      });
    }

    return { updatedMerge, restoredReport };
  });

  // Non-blocking idempotent notification post-commit via single outbox delivery path
  try {
    const reporterId = txResult.restoredReport.createdBy || null;
    if (reporterId) {
      await deliverOutboxEventPostCommit(`duplicate_unmerged:${txResult.updatedMerge.mergeId}`);
    }
  } catch (notifErr) {
    logger.error(
      { err: notifErr, mergeId: txResult.updatedMerge.mergeId },
      '[Duplicates] Non-blocking duplicate_unmerged notification failed'
    );
  }

  return txResult.updatedMerge;
};

/**
 * View merge history (authority/admin only).
 */
const getMergeHistory = async ({ reportId, status, page = 1, limit = 20 } = {}, actor) => {
  assertAuthorityActor(actor);

  const parsedPage = Math.max(1, Number(page) || 1);
  const parsedLimit = Math.min(100, Math.max(1, Number(limit) || 20));
  const skip = (parsedPage - 1) * parsedLimit;

  const filter = {};
  if (reportId) {
    const cleanId = String(reportId).trim();
    filter.$or = [{ canonicalReportId: cleanId }, { duplicateReportId: cleanId }];
  }
  if (status && ['active', 'reversed'].includes(status)) {
    filter.status = status;
  }

  const [items, total] = await Promise.all([
    MergeRecord.find(filter)
      .sort({ mergedAt: -1 })
      .skip(skip)
      .limit(parsedLimit)
      .lean(),
    MergeRecord.countDocuments(filter)
  ]);

  return {
    items,
    pagination: {
      page: parsedPage,
      limit: parsedLimit,
      total,
      totalPages: Math.max(1, Math.ceil(total / parsedLimit))
    }
  };
};

const DUPLICATE_RECOVERY_LOCK_KEY = 'duplicate-recovery-sweep';
const DUPLICATE_RECOVERY_TTL_MS = 2 * 60 * 1000;

/**
 * MongoDB-backed recovery sweeper for reports whose duplicate-detection job
 * was lost during a Redis outage or interrupted by a worker crash.
 *
 * Pending state is durably represented by `duplicateCheckedAt: null` on eligible
 * geo-located reports; `duplicateCheckedAt` is only set by the worker after
 * candidate discovery completes.
 */
const recoverPendingDuplicateChecks = async ({
  batchSize = 50,
  graceMs = 15000,
  holderId = `dup-recovery-${process.pid}-${Date.now()}`,
  enqueuer = producers.enqueueDuplicateCheck,
  queue = duplicateDetectionQueue
} = {}) => {
  if (!env.duplicateDetectionEnabled || !env.duplicateWorkerEnabled) {
    return {
      status: 'skipped',
      reason: 'feature_flags_disabled',
      scanned: 0,
      enqueued: 0,
      skippedActive: 0,
      errors: 0
    };
  }

  const acquired = await acquireLease(DUPLICATE_RECOVERY_LOCK_KEY, holderId, DUPLICATE_RECOVERY_TTL_MS);
  if (!acquired) {
    return {
      status: 'skipped_lease_held',
      scanned: 0,
      enqueued: 0,
      skippedActive: 0,
      errors: 0
    };
  }

  const stats = {
    status: 'completed',
    scanned: 0,
    enqueued: 0,
    skippedActive: 0,
    errors: 0
  };

  try {
    const cutoff = new Date(Date.now() - Math.max(0, graceMs));
    const pendingReports = await Report.find({
      duplicateCheckedAt: null,
      isSeed: { $ne: true },
      canonicalReportId: null,
      status: { $nin: INELIGIBLE_STATUSES },
      'geo.coordinates.1': { $exists: true },
      createdAt: { $lte: cutoff }
    })
      .sort({ createdAt: 1 })
      .limit(batchSize)
      .select('reportId')
      .lean();

    stats.scanned = pendingReports.length;

    for (const report of pendingReports) {
      const stableJobId = `dupcheck:${report.reportId}`;
      try {
        if (queue && typeof queue.getJob === 'function') {
          const existingJob = await queue.getJob(stableJobId);
          if (existingJob) {
            const state = await existingJob.getState();
            if (state === 'waiting' || state === 'active' || state === 'delayed' || state === 'prioritized') {
              stats.skippedActive += 1;
              continue;
            }
            // Stale completed/failed job while duplicateCheckedAt is still null
            await existingJob.remove().catch(() => {});
          }
        }

        await enqueuer(report.reportId, { jobId: stableJobId });
        stats.enqueued += 1;
      } catch (err) {
        stats.errors += 1;
        logger.warn(
          { err, reportId: report.reportId },
          '[Duplicate Recovery] Failed to re-enqueue pending duplicate check'
        );
      }
    }

    return stats;
  } finally {
    await releaseLease(DUPLICATE_RECOVERY_LOCK_KEY, holderId).catch(() => {});
  }
};

module.exports = {
  INELIGIBLE_STATUSES,
  findDuplicateCandidates,
  getDuplicateDetails,
  mergeDuplicateReport,
  unmergeDuplicateReport,
  getMergeHistory,
  recoverPendingDuplicateChecks
};
