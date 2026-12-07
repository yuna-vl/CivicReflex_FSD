/**
 * src/modules/sla/sla.service.js
 *
 * Purpose:
 * Core SLA monitoring, deadline calculation, and atomic escalation engine.
 * - Uses UTC calendar hours based on Settings severity thresholds.
 * - Supports pause/resume (Clarification Requested), Resolved completion,
 *   fresh deadlines on Reopen (preserving slaHistory), and severity recomputation.
 * - Runs batched, idempotent sweeps for Unassigned Timeout, L0 (80% warning),
 *   L1 (breach), and L2 (admin escalation after autoEscalationDays).
 */

const crypto = require('crypto');
const Ticket = require('../tickets/ticket.model');
const Report = require('../reports/report.model');
const {
  getEffectiveSlaSettings: loadAuthoritativeSlaSettings
} = require('../settings/settings.service');
const SlaSweepLog = require('./slaSweepLog.model');
const { appendAuditInSession, runInAuditTransaction } = require('../audit/audit.service');
const {
  getSlaHours,
  setCachedSlaHours,
  calculateExpectedResolutionDate
} = require('../../constants/sla');
const env = require('../../config/env');
const logger = require('../../config/logger');
const { enqueueOutboxEventInSession, deliverOutboxEventPostCommit } = require('../notifications/outbox.service');

const AUDIT_TO_OUTBOX_EVENT = {
  SLA_WARNING: 'sla_warning',
  SLA_BREACHED: 'sla_breached',
  ADMIN_ESCALATION: 'sla_escalation',
  ASSIGNMENT_TIMEOUT: 'assignment_timeout'
};

const SLA_PAUSED_STATUS = 'Clarification Requested';
const SLA_STOPPED_STATUSES = [
  'Resolved',
  'Citizen-Confirmed',
  'Duplicate',
  'Rejected by Moderation',
  SLA_PAUSED_STATUS
];

/**
 * Loads active validated Settings from MongoDB via settings.service.js.
 * Refuses silent hardcoded fallbacks if MongoDB is unavailable or settings are invalid.
 */
const getEffectiveSlaSettings = async () => {
  return loadAuthoritativeSlaSettings({ allowCreate: true });
};

/**
 * Computes initial SLA fields for a newly created or reopened ticket.
 */
const computeInitialSlaFields = (severity = 'Medium', startDate = new Date(), settings) => {
  const windowStart = new Date(startDate);
  const durationHours = getSlaHours(severity, settings);
  const expectedResolutionDate = calculateExpectedResolutionDate(severity, windowStart, settings);
  const assignmentDeadlineAt = new Date(
    windowStart.getTime() + env.slaAssignmentDeadlineHours * 3600 * 1000
  );

  return {
    slaWindowStartAt: windowStart,
    slaDurationHours: durationHours,
    expectedResolutionDate,
    assignmentDeadlineAt
  };
};

/**
 * Atomically applies a ticket escalation, timeline/report update, and its mandatory
 * audit entry inside a single MongoDB ACID transaction so neither can succeed without the other.
 */
const applyEscalationAtomically = async ({
  filter,
  update,
  ticket,
  stageName,
  title,
  description,
  now,
  auditParams
}) => {
  return runInAuditTransaction(async (session) => {
    const updated = await Ticket.findOneAndUpdate(filter, update, { new: true, session });
    if (!updated) {
      return null;
    }

    await Ticket.updateOne(
      { _id: updated._id },
      {
        $push: {
          timeline: {
            stage: stageName,
            title,
            description,
            date: now,
            completed: true,
            officer: 'System (SLA Monitor)'
          }
        }
      },
      { session }
    );

    if (Array.isArray(ticket.reportIds) && ticket.reportIds.length > 0) {
      await Report.updateMany(
        { reportId: { $in: ticket.reportIds } },
        {
          $push: {
            actionsTaken: {
              timestamp: now,
              action: `${title}: ${description}`
            }
          }
        },
        { session }
      );
    }

    await appendAuditInSession(session, auditParams);

    const outboxEventType = AUDIT_TO_OUTBOX_EVENT[auditParams?.action];
    if (outboxEventType) {
      const cycleKey = `${outboxEventType}:${updated.ticketNumber}:cycle-${updated.slaCycle || 1}`;
      await enqueueOutboxEventInSession(session, {
        eventType: outboxEventType,
        ticket: updated.toObject(),
        extra: { eventKeyPrefix: cycleKey },
        idempotencyKey: cycleKey
      });
    }

    return updated;
  });
};

/**
 * Runs a batched, idempotent SLA sweep across active tickets.
 * Never changes ticket.currentStatus; uses atomic conditional updates.
 */
const runSlaSweep = async ({
  dryRun = env.slaDryRun,
  batchSize = 200,
  now = new Date(),
  shouldContinue = null
} = {}) => {
  const startedAt = new Date();
  const runId = `SLA-SWEEP-${startedAt.toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
  const settings = await getEffectiveSlaSettings();
  const warningRatio = env.slaWarningThresholdRatio || 0.8;
  const adminEscalationMs = (settings.autoEscalationDays ?? 3) * 24 * 3600 * 1000;

  const stats = {
    runId,
    mode: dryRun ? 'dry-run' : 'live',
    startedAt,
    ticketsScanned: 0,
    warningsGenerated: 0,
    breachesGenerated: 0,
    adminEscalationsGenerated: 0,
    unassignedEscalationsGenerated: 0,
    skipped: 0,
    errorCount: 0,
    errorMessages: [],
    outcomes: [],
    abortedLeaseLost: false
  };

  let lastId = null;
  let hasMore = true;

  while (hasMore) {
    if (typeof shouldContinue === 'function' && !shouldContinue()) {
      logger.warn({ runId }, '[SLA Sweep] Aborting sweep — distributed lease ownership lost or worker shutting down');
      stats.abortedLeaseLost = true;
      break;
    }

    const query = {
      currentStatus: { $nin: SLA_STOPPED_STATUSES },
      slaPausedAt: null
    };
    if (lastId) {
      query._id = { $gt: lastId };
    }

    const batch = await Ticket.find(query)
      .sort({ _id: 1 })
      .limit(batchSize)
      .lean();

    if (batch.length === 0) {
      hasMore = false;
      break;
    }

    lastId = batch[batch.length - 1]._id;
    if (batch.length < batchSize) {
      hasMore = false;
    }

    for (const ticket of batch) {
      if (typeof shouldContinue === 'function' && !shouldContinue()) {
        logger.warn({ runId }, '[SLA Sweep] Stopping batch mid-sweep — distributed lease ownership lost or worker shutting down');
        stats.abortedLeaseLost = true;
        hasMore = false;
        break;
      }

      stats.ticketsScanned += 1;
      try {
        let acted = false;

        // 1. Unassigned ticket assignment-deadline escalation
        if (
          !ticket.assignedOfficerId &&
          ticket.assignmentDeadlineAt &&
          now >= new Date(ticket.assignmentDeadlineAt) &&
          !ticket.assignmentEscalatedAt
        ) {
          if (dryRun) {
            stats.unassignedEscalationsGenerated += 1;
            stats.outcomes.push({ ticketNumber: ticket.ticketNumber, type: 'ASSIGNMENT_TIMEOUT' });
            acted = true;
          } else {
            const updated = await applyEscalationAtomically({
              filter: {
                _id: ticket._id,
                assignedOfficerId: null,
                assignmentEscalatedAt: null,
                currentStatus: { $nin: SLA_STOPPED_STATUSES },
                slaPausedAt: null
              },
              update: { $set: { assignmentEscalatedAt: now } },
              ticket,
              stageName: 'SLA Assignment Timeout',
              title: 'Unassigned Ticket Escalation',
              description: `Ticket ${ticket.ticketNumber} remained unassigned past assignment deadline.`,
              now,
              auditParams: {
                action: 'ASSIGNMENT_TIMEOUT',
                relatedRecord: ticket.ticketNumber,
                user: 'System (SLA Monitor)',
                role: 'system',
                description: `Ticket ${ticket.ticketNumber} remained unassigned past assignment deadline (${new Date(ticket.assignmentDeadlineAt).toISOString()}).`
              }
            });
            if (updated) {
              stats.unassignedEscalationsGenerated += 1;
              stats.outcomes.push({ ticketNumber: ticket.ticketNumber, type: 'ASSIGNMENT_TIMEOUT' });
              acted = true;
            }
          }
        }

        const deadline = ticket.expectedResolutionDate ? new Date(ticket.expectedResolutionDate) : null;
        if (!deadline) {
          if (!acted) stats.skipped += 1;
          continue;
        }

        const breachBase = ticket.slaBreachedAt ? new Date(ticket.slaBreachedAt) : deadline;
        const level2Eligible =
          now >= new Date(breachBase.getTime() + adminEscalationMs) &&
          ticket.escalationLevel !== 2;

        // 2. Level 1 — SLA Breach (must be recorded before or alongside L2)
        if (now >= deadline && !ticket.slaBreachedAt) {
          if (dryRun) {
            stats.breachesGenerated += 1;
            stats.outcomes.push({ ticketNumber: ticket.ticketNumber, type: 'SLA_BREACHED', level: 1 });
            acted = true;
          } else {
            const breached = await applyEscalationAtomically({
              filter: {
                _id: ticket._id,
                slaBreachedAt: null,
                currentStatus: { $nin: SLA_STOPPED_STATUSES },
                slaPausedAt: null
              },
              update: {
                $set: {
                  slaBreachedAt: now,
                  escalationLevel: 1
                }
              },
              ticket,
              stageName: 'SLA Breach (L1)',
              title: 'SLA Deadline Breached',
              description: `Ticket ${ticket.ticketNumber} breached SLA deadline (${deadline.toISOString()}).`,
              now,
              auditParams: {
                action: 'SLA_BREACHED',
                relatedRecord: ticket.ticketNumber,
                user: 'System (SLA Monitor)',
                role: 'system',
                description: `Level 1 SLA breach recorded for ${ticket.ticketNumber}; deadline was ${deadline.toISOString()}.`
              }
            });
            if (breached) {
              stats.breachesGenerated += 1;
              stats.outcomes.push({ ticketNumber: ticket.ticketNumber, type: 'SLA_BREACHED', level: 1 });
              acted = true;
            }
          }
        }

        // 3. Level 2 — Administrative Escalation after configured autoEscalationDays
        if (level2Eligible) {
          if (dryRun) {
            stats.adminEscalationsGenerated += 1;
            stats.outcomes.push({ ticketNumber: ticket.ticketNumber, type: 'ADMIN_ESCALATION', level: 2 });
            acted = true;
          } else {
            const escalated = await applyEscalationAtomically({
              filter: {
                _id: ticket._id,
                escalationLevel: { $ne: 2 },
                currentStatus: { $nin: SLA_STOPPED_STATUSES },
                slaPausedAt: null
              },
              update: {
                $set: {
                  escalationLevel: 2,
                  slaBreachedAt: ticket.slaBreachedAt || now
                }
              },
              ticket,
              stageName: 'Administrative Escalation (L2)',
              title: 'Level 2 Administrative Escalation',
              description: `Ticket ${ticket.ticketNumber} unresolved ${settings.autoEscalationDays} day(s) after SLA breach.`,
              now,
              auditParams: {
                action: 'ADMIN_ESCALATION',
                relatedRecord: ticket.ticketNumber,
                user: 'System (SLA Monitor)',
                role: 'system',
                description: `Level 2 administrative escalation triggered for ${ticket.ticketNumber} (${settings.autoEscalationDays} day(s) post-breach).`
              }
            });
            if (escalated) {
              stats.adminEscalationsGenerated += 1;
              stats.outcomes.push({ ticketNumber: ticket.ticketNumber, type: 'ADMIN_ESCALATION', level: 2 });
              acted = true;
            }
          }
        }

        // 4. Level 0 — Warning at >= 80% of SLA window (only if not yet breached or warned)
        if (now < deadline && !ticket.slaBreachedAt && !ticket.slaWarnedAt) {
          const windowStart = new Date(ticket.slaWindowStartAt || ticket.submissionDate || ticket.createdAt);
          const pausedMs = Number(ticket.slaTotalPausedMs) || 0;
          const totalEffectiveMs = Math.max(0, deadline.getTime() - windowStart.getTime() - pausedMs);
          const elapsedEffectiveMs = Math.max(0, now.getTime() - windowStart.getTime() - pausedMs);

          if (totalEffectiveMs > 0 && elapsedEffectiveMs / totalEffectiveMs >= warningRatio) {
            if (dryRun) {
              stats.warningsGenerated += 1;
              stats.outcomes.push({ ticketNumber: ticket.ticketNumber, type: 'SLA_WARNING', level: 0 });
              acted = true;
            } else {
              const warned = await applyEscalationAtomically({
                filter: {
                  _id: ticket._id,
                  slaWarnedAt: null,
                  slaBreachedAt: null,
                  currentStatus: { $nin: SLA_STOPPED_STATUSES },
                  slaPausedAt: null
                },
                update: {
                  $set: {
                    slaWarnedAt: now,
                    escalationLevel: ticket.escalationLevel ?? 0
                  }
                },
                ticket,
                stageName: 'SLA Warning (L0)',
                title: 'SLA Warning Threshold Reached',
                description: `Ticket ${ticket.ticketNumber} reached ${Math.round(warningRatio * 100)}% of its SLA window.`,
                now,
                auditParams: {
                  action: 'SLA_WARNING',
                  relatedRecord: ticket.ticketNumber,
                  user: 'System (SLA Monitor)',
                  role: 'system',
                  description: `Level 0 SLA warning (${Math.round(warningRatio * 100)}% elapsed) recorded for ${ticket.ticketNumber}.`
                }
              });
              if (warned) {
                stats.warningsGenerated += 1;
                stats.outcomes.push({ ticketNumber: ticket.ticketNumber, type: 'SLA_WARNING', level: 0 });
                acted = true;
              }
            }
          }
        }

        if (!acted) {
          stats.skipped += 1;
        }
      } catch (err) {
        stats.errorCount += 1;
        stats.errorMessages.push(`${ticket.ticketNumber}: ${err.message}`);
        logger.error({ err, ticketNumber: ticket.ticketNumber }, '[SLA Sweep] Error processing ticket');
      }
    }
  }

  const completedAt = new Date();
  const durationMs = completedAt.getTime() - startedAt.getTime();
  const status = stats.errorCount === 0 ? 'success' : stats.ticketsScanned > stats.errorCount ? 'partial' : 'failed';

  await SlaSweepLog.create({
    runId,
    mode: stats.mode,
    startedAt,
    completedAt,
    durationMs,
    ticketsScanned: stats.ticketsScanned,
    warningsGenerated: stats.warningsGenerated,
    breachesGenerated: stats.breachesGenerated,
    adminEscalationsGenerated: stats.adminEscalationsGenerated,
    unassignedEscalationsGenerated: stats.unassignedEscalationsGenerated,
    skipped: stats.skipped,
    errorCount: stats.errorCount,
    errorMessages: stats.errorMessages.slice(0, 50),
    status
  });

  if (!dryRun && stats.outcomes.length > 0) {
    const outcomeEventMap = {
      SLA_WARNING: 'sla_warning',
      SLA_BREACHED: 'sla_breached',
      ADMIN_ESCALATION: 'sla_escalation',
      ASSIGNMENT_TIMEOUT: 'assignment_timeout'
    };

    const ticketNumbers = [...new Set(stats.outcomes.map((o) => o.ticketNumber))];
    const affectedTickets = await Ticket.find({ ticketNumber: { $in: ticketNumbers } }).lean();
    const ticketByNumber = new Map(affectedTickets.map((t) => [t.ticketNumber, t]));

    for (const outcome of stats.outcomes) {
      const eventType = outcomeEventMap[outcome.type];
      if (!eventType) continue;
      const ticket = ticketByNumber.get(outcome.ticketNumber);
      if (!ticket) continue;

      const cycleKey = `${eventType}:${ticket.ticketNumber}:cycle-${ticket.slaCycle || 1}`;
      try {
        await deliverOutboxEventPostCommit(cycleKey);
      } catch (notifErr) {
        logger.error(
          { err: notifErr, ticketNumber: outcome.ticketNumber, eventType },
          '[SLA Sweep] Non-blocking notification dispatch failed'
        );
      }
    }
  }

  return {
    ...stats,
    completedAt,
    durationMs,
    status
  };
};

/**
 * Returns latest SLA sweep health; flags unhealthy if no successful sweep in > 1 hour.
 */
const getSlaHealth = async (now = new Date()) => {
  const latestSuccess = await SlaSweepLog.findOne({ status: { $in: ['success', 'partial'] } })
    .sort({ completedAt: -1 })
    .lean();

  const staleThresholdMs = 60 * 60 * 1000; // 1 hour
  const lastCompletedAt = latestSuccess?.completedAt ? new Date(latestSuccess.completedAt) : null;
  const isStale = !lastCompletedAt || now.getTime() - lastCompletedAt.getTime() > staleThresholdMs;

  return {
    lastSweep: latestSuccess || null,
    isStale,
    warning: isStale ? 'No successful SLA sweep recorded in the last hour' : null
  };
};

module.exports = {
  SLA_PAUSED_STATUS,
  SLA_STOPPED_STATUSES,
  getEffectiveSlaSettings,
  computeInitialSlaFields,
  runSlaSweep,
  getSlaHealth
};
