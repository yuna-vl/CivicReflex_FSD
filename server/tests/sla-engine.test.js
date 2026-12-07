/**
 * tests/sla-engine.test.js
 *
 * Phase 1 SLA Engine & Governance Audit Integration Suite (MongoMemoryReplSet):
 * 1. Normal SLA deadline calculation (UTC calendar hours from Settings).
 * 2. Clarification pause & resume (deadline shifted; paused tickets skipped in sweep).
 * 3. SLA met at Resolved (Citizen-Confirmed not required).
 * 4. Reopening gives fresh deadline while preserving historical breaches & incrementing reopenCount.
 * 5. Severity change recomputes deadline without erasing slaHistory.
 * 6. Settings change applies to new tickets only; existing tickets keep original deadline.
 * 7. Assignment deadline escalation for unassigned tickets.
 * 8. L0 (80% warning), L1 (breach), and L2 (admin escalation after autoEscalationDays).
 * 9. Concurrent sweep execution & duplicate-job idempotency.
 * 10. Audit failure prevents required governance/ticket operation from succeeding.
 * 11. Audit chain remains intact after SLA escalations.
 */

const mongoose = require('mongoose');
const { app, request, createTestUser } = require('./helpers');
const Ticket = require('../src/modules/tickets/ticket.model');
const Report = require('../src/modules/reports/report.model');
const Category = require('../src/modules/categories/category.model');
const Settings = require('../src/modules/settings/settings.model');
const SlaSweepLog = require('../src/modules/sla/slaSweepLog.model');
const AuditLog = require('../src/modules/audit/auditLog.model');
const { runSlaSweep, getSlaHealth } = require('../src/modules/sla/sla.service');
const { processSlaJob } = require('../src/workers/slaWorker');
const { verifyChain } = require('../src/modules/audit/audit.service');

describe('Phase 1 SLA Engine & Escalation Suite', () => {
  let admin;
  let authority;
  let officer;
  let citizen;

  beforeEach(async () => {
    admin = await createTestUser('admin');
    authority = await createTestUser('authority');
    officer = await createTestUser('field_officer', { department: 'Roads and Infrastructure' });
    citizen = await createTestUser('citizen');

    await Category.create({
      name: 'Road Damage / Potholes',
      department: 'Roads and Infrastructure',
      defaultPriority: 'High',
      defaultSlaHours: 24,
      status: 'Active'
    });

    await Settings.create({
      highSlaHours: 24,
      mediumSlaHours: 48,
      lowSlaHours: 120,
      autoEscalationDays: 3
    });
  });

  const createTicketViaApi = async (severity = 'Medium') => {
    const res = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        title: `Pothole ${Date.now()}`,
        category: 'Road Damage / Potholes',
        description: 'Deep pothole near junction',
        wardNumber: 'Ward 14',
        severity
      })
      .expect(201);

    const ticket = await Ticket.findOne({ ticketNumber: res.body.data.ticketNumber });
    return { report: res.body.data, ticket };
  };

  it('calculates normal SLA deadline in UTC calendar hours and retains original deadline when Settings change', async () => {
    const { ticket: existingTicket } = await createTicketViaApi('High');
    const originalDeadline = new Date(existingTicket.expectedResolutionDate);
    expect(existingTicket.slaDurationHours).toBe(24);
    expect(existingTicket.assignmentDeadlineAt).not.toBeNull();

    // Admin updates global highSlaHours from 24 to 72
    await request(app)
      .put('/api/admin/settings')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ highSlaHours: 72 })
      .expect(200);

    // Existing ticket retains original 24h deadline
    const reloadedExisting = await Ticket.findOne({ ticketNumber: existingTicket.ticketNumber });
    expect(reloadedExisting.expectedResolutionDate.getTime()).toBe(originalDeadline.getTime());
    expect(reloadedExisting.slaDurationHours).toBe(24);

    // Newly created ticket uses updated 72h setting
    const { ticket: newTicket } = await createTicketViaApi('High');
    expect(newTicket.slaDurationHours).toBe(72);
    const diffHours =
      (new Date(newTicket.expectedResolutionDate).getTime() - new Date(newTicket.slaWindowStartAt).getTime()) /
      3600000;
    expect(Math.round(diffHours)).toBe(72);
  });

  it('pauses SLA clock on Clarification Requested, skips paused tickets in sweep, and resumes with shifted deadline', async () => {
    const { report, ticket } = await createTicketViaApi('Medium');
    const initialDeadline = new Date(ticket.expectedResolutionDate).getTime();

    // Admin requests clarification via moderation endpoint -> pauses SLA clock
    await request(app)
      .post(`/api/admin/moderation/${report.reportId}/decision`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'clarify', reason: 'Need clearer photo' })
      .expect(200);

    const paused = await Ticket.findById(ticket._id);
    expect(paused.currentStatus).toBe('Clarification Requested');
    expect(paused.slaPausedAt).not.toBeNull();

    // Backdate slaPausedAt by 1h and set deadline to past -> sweep must still skip paused ticket
    await Ticket.updateOne(
      { _id: ticket._id },
      {
        $set: {
          slaPausedAt: new Date(Date.now() - 3600 * 1000),
          expectedResolutionDate: new Date(Date.now() - 1000)
        }
      }
    );
    const sweepWhilePaused = await runSlaSweep({ dryRun: false });
    expect(sweepWhilePaused.breachesGenerated).toBe(0);

    // Restore future deadline before resuming via moderation approve
    await Ticket.updateOne(
      { _id: ticket._id },
      { $set: { expectedResolutionDate: new Date(initialDeadline) } }
    );

    await request(app)
      .post(`/api/admin/moderation/${report.reportId}/decision`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'approve', reason: 'Clarification received' })
      .expect(200);

    const resumed = await Ticket.findById(ticket._id);
    expect(resumed.slaPausedAt).toBeNull();
    expect(resumed.slaTotalPausedMs).toBeGreaterThanOrEqual(3500 * 1000);
    expect(new Date(resumed.expectedResolutionDate).getTime()).toBeGreaterThan(initialDeadline + 3500 * 1000);
  });

  it('marks SLA as met at Resolved (Citizen-Confirmed not required) and excludes terminal/Duplicate/Rejected tickets from sweep', async () => {
    const { ticket } = await createTicketViaApi('High');

    // Assign and progress to Resolved before deadline
    await request(app)
      .post(`/api/tickets/${ticket.ticketNumber}/assign`)
      .set('Authorization', `Bearer ${authority.token}`)
      .send({
        department: 'Roads and Infrastructure',
        officerId: officer.user.userCode,
        officerName: officer.user.name
      })
      .expect(200);

    await request(app)
      .patch(`/api/tickets/${ticket.ticketNumber}/status`)
      .set('Authorization', `Bearer ${officer.token}`)
      .send({ status: 'In Progress', note: 'Work started' })
      .expect(200);

    await request(app)
      .patch(`/api/tickets/${ticket.ticketNumber}/status`)
      .set('Authorization', `Bearer ${officer.token}`)
      .send({ status: 'Resolved', note: 'Resolved on site' })
      .expect(200);

    const resolved = await Ticket.findOne({ ticketNumber: ticket.ticketNumber });
    expect(resolved.currentStatus).toBe('Resolved');
    expect(resolved.resolvedAt).not.toBeNull();
    expect(resolved.slaMetAt).not.toBeNull();

    // Even if we move expectedResolutionDate to the past now, sweep must NOT escalate Resolved, Citizen-Confirmed, Duplicate, or Rejected
    await Ticket.updateOne({ _id: resolved._id }, { $set: { expectedResolutionDate: new Date(Date.now() - 86400000) } });

    await Ticket.create([
      {
        ticketNumber: 'CR-2026-9901',
        category: 'Road Damage / Potholes',
        currentStatus: 'Citizen-Confirmed',
        urgencyLevel: 'High',
        expectedResolutionDate: new Date(Date.now() - 86400000),
        subject: 'Confirmed'
      },
      {
        ticketNumber: 'CR-2026-9902',
        category: 'Road Damage / Potholes',
        currentStatus: 'Duplicate',
        urgencyLevel: 'High',
        expectedResolutionDate: new Date(Date.now() - 86400000),
        subject: 'Dup'
      },
      {
        ticketNumber: 'CR-2026-9903',
        category: 'Road Damage / Potholes',
        currentStatus: 'Rejected by Moderation',
        urgencyLevel: 'High',
        expectedResolutionDate: new Date(Date.now() - 86400000),
        subject: 'Rejected'
      }
    ]);

    const sweep = await runSlaSweep({ dryRun: false });
    expect(sweep.breachesGenerated).toBe(0);
    expect(sweep.warningsGenerated).toBe(0);
    expect(sweep.adminEscalationsGenerated).toBe(0);
  });

  it('gives reopened tickets a fresh SLA deadline, increments reopenCount, and preserves historical breach history', async () => {
    const { ticket } = await createTicketViaApi('High');
    const pastBreach = new Date(Date.now() - 2 * 3600 * 1000);

    await Ticket.updateOne(
      { _id: ticket._id },
      {
        $set: {
          currentStatus: 'Resolved',
          slaBreachedAt: pastBreach,
          escalationLevel: 1,
          resolvedAt: new Date(Date.now() - 3600 * 1000)
        }
      }
    );

    const reopenRes = await request(app)
      .patch(`/api/tickets/${ticket.ticketNumber}/status`)
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({ status: 'Reopened - Under Investigation', note: 'Pothole resurfaced' })
      .expect(200);

    const reopened = await Ticket.findOne({ ticketNumber: ticket.ticketNumber });
    expect(reopenRes.body.data.currentStatus).toBe('Reopened - Under Investigation');
    expect(reopened.reopenCount).toBe(1);
    expect(reopened.slaBreachedAt).toBeNull();
    expect(reopened.escalationLevel).toBeNull();
    expect(new Date(reopened.expectedResolutionDate).getTime()).toBeGreaterThan(Date.now());
    expect(reopened.slaHistory).toHaveLength(1);
    expect(new Date(reopened.slaHistory[0].breachedAt).getTime()).toBe(pastBreach.getTime());
    expect(reopened.slaHistory[0].escalationLevel).toBe(1);
  });

  it('recomputes SLA deadline on severity change without erasing slaHistory', async () => {
    const { ticket } = await createTicketViaApi('Low'); // 120h
    const lowDeadline = new Date(ticket.expectedResolutionDate).getTime();

    await request(app)
      .post(`/api/tickets/${ticket.ticketNumber}/assign`)
      .set('Authorization', `Bearer ${authority.token}`)
      .send({
        department: 'Roads and Infrastructure',
        officerId: officer.user.userCode,
        officerName: officer.user.name,
        priority: 'Critical' // 24h
      })
      .expect(200);

    const updated = await Ticket.findOne({ ticketNumber: ticket.ticketNumber });
    expect(updated.urgencyLevel).toBe('Critical');
    expect(updated.slaDurationHours).toBe(24);
    expect(new Date(updated.expectedResolutionDate).getTime()).toBeLessThan(lowDeadline);
    expect(updated.slaHistory).toHaveLength(1);
    expect(updated.slaHistory[0].urgencyLevel).toBe('Low');
  });

  it('triggers Assignment Timeout, L0 (80%), L1 (Breach), and L2 (Admin Escalation) idempotently under concurrent sweeps', async () => {
    const now = new Date();
    const hour = 3600 * 1000;
    const day = 24 * hour;

    // 1. L0 warning ticket (90% elapsed of 10h window, assigned)
    await Ticket.create({
      ticketNumber: 'CR-2026-9801',
      category: 'Road Damage / Potholes',
      currentStatus: 'Assigned',
      urgencyLevel: 'High',
      assignedOfficerId: officer.user.userCode,
      slaWindowStartAt: new Date(now.getTime() - 9 * hour),
      expectedResolutionDate: new Date(now.getTime() + 1 * hour),
      assignmentDeadlineAt: new Date(now.getTime() - 1 * hour),
      subject: 'L0 test'
    });

    // 2. Unassigned overdue + L1 breach ticket (1h past deadline, < 3 days)
    await Ticket.create({
      ticketNumber: 'CR-2026-9802',
      category: 'Road Damage / Potholes',
      currentStatus: 'Reported',
      urgencyLevel: 'High',
      assignedOfficerId: null,
      slaWindowStartAt: new Date(now.getTime() - 25 * hour),
      expectedResolutionDate: new Date(now.getTime() - 1 * hour),
      assignmentDeadlineAt: new Date(now.getTime() - 13 * hour),
      subject: 'L1 + Unassigned test'
    });

    // 3. L2 admin escalation ticket (4 days past deadline, autoEscalationDays = 3)
    await Ticket.create({
      ticketNumber: 'CR-2026-9803',
      category: 'Road Damage / Potholes',
      currentStatus: 'In Progress',
      urgencyLevel: 'High',
      assignedOfficerId: officer.user.userCode,
      slaWindowStartAt: new Date(now.getTime() - 5 * day),
      expectedResolutionDate: new Date(now.getTime() - 4 * day),
      assignmentDeadlineAt: new Date(now.getTime() - 4 * day),
      subject: 'L2 test'
    });

    // Run two sweeps concurrently to test atomic conditional idempotency
    const [s1, s2] = await Promise.all([
      runSlaSweep({ dryRun: false, now }),
      runSlaSweep({ dryRun: false, now })
    ]);

    expect(s1.warningsGenerated + s2.warningsGenerated).toBe(1);
    expect(s1.breachesGenerated + s2.breachesGenerated).toBe(2); // 9802 + 9803
    expect(s1.adminEscalationsGenerated + s2.adminEscalationsGenerated).toBe(1); // 9803
    expect(s1.unassignedEscalationsGenerated + s2.unassignedEscalationsGenerated).toBe(1); // 9802

    // Running a third sweep via processSlaJob must generate 0 new escalations
    const s3 = await processSlaJob({ id: 'job-dup', name: 'sla-sweep', data: { dryRun: false } });
    expect(s3.warningsGenerated).toBe(0);
    expect(s3.breachesGenerated).toBe(0);
    expect(s3.adminEscalationsGenerated).toBe(0);
    expect(s3.unassignedEscalationsGenerated).toBe(0);

    // Status must NOT be altered by breach
    const t9802 = await Ticket.findOne({ ticketNumber: 'CR-2026-9802' });
    const t9803 = await Ticket.findOne({ ticketNumber: 'CR-2026-9803' });
    expect(t9802.currentStatus).toBe('Reported');
    expect(t9802.escalationLevel).toBe(1);
    expect(t9802.assignmentEscalatedAt).not.toBeNull();
    expect(t9803.currentStatus).toBe('In Progress');
    expect(t9803.escalationLevel).toBe(2);

    // Sweep logs & health check
    expect(await SlaSweepLog.countDocuments()).toBe(3);
    const health = await getSlaHealth(now);
    expect(health.isStale).toBe(false);

    // Audit chain intact after concurrent SLA escalations
    const chain = await verifyChain();
    expect(chain.status).toBe('intact');
  });

  it('prevents governance/ticket mutation from succeeding if required audit commit fails', async () => {
    const startSessionSpy = jest
      .spyOn(mongoose, 'startSession')
      .mockRejectedValueOnce(new Error('Audit transaction failed'));

    const res = await request(app)
      .put('/api/admin/settings')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ highSlaHours: 99 });

    expect(res.status).toBe(500);
    expect(await AuditLog.countDocuments({ action: 'SETTINGS_UPDATED' })).toBe(0);
    startSessionSpy.mockRestore();
  });

  it('accumulates slaTotalPausedMs across multiple clarification pause/resume cycles and preserves pause on severity change', async () => {
    const { report, ticket } = await createTicketViaApi('Low'); // 120h
    const t0Deadline = new Date(ticket.expectedResolutionDate).getTime();

    // Cycle 1: Pause for 30m
    await request(app)
      .post(`/api/admin/moderation/${report.reportId}/decision`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'clarify', reason: 'Cycle 1 clarify' })
      .expect(200);
    await Ticket.updateOne({ _id: ticket._id }, { $set: { slaPausedAt: new Date(Date.now() - 1800 * 1000) } });

    await request(app)
      .post(`/api/admin/moderation/${report.reportId}/decision`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'approve', reason: 'Cycle 1 resolved' })
      .expect(200);

    const afterCycle1 = await Ticket.findById(ticket._id);
    expect(afterCycle1.slaTotalPausedMs).toBeGreaterThanOrEqual(1750 * 1000);
    const t1Deadline = new Date(afterCycle1.expectedResolutionDate).getTime();
    expect(t1Deadline).toBeGreaterThan(t0Deadline + 1750 * 1000);

    // Cycle 2: Pause for another 30m
    await request(app)
      .post(`/api/admin/moderation/${report.reportId}/decision`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'clarify', reason: 'Cycle 2 clarify' })
      .expect(200);
    await Ticket.updateOne({ _id: ticket._id }, { $set: { slaPausedAt: new Date(Date.now() - 1800 * 1000) } });

    // Resume Cycle 2
    await request(app)
      .post(`/api/admin/moderation/${report.reportId}/decision`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'approve', reason: 'Cycle 2 resolved' })
      .expect(200);

    const afterCycle2 = await Ticket.findById(ticket._id);
    expect(afterCycle2.slaPausedAt).toBeNull();
    expect(afterCycle2.slaTotalPausedMs).toBeGreaterThanOrEqual(3500 * 1000);
    expect(new Date(afterCycle2.expectedResolutionDate).getTime()).toBeGreaterThan(t1Deadline + 1750 * 1000);

    // Reassign with High severity while preserving accumulated slaTotalPausedMs
    await request(app)
      .post(`/api/tickets/${ticket.ticketNumber}/assign`)
      .set('Authorization', `Bearer ${authority.token}`)
      .send({
        department: 'Roads and Infrastructure',
        officerId: officer.user.userCode,
        officerName: officer.user.name,
        priority: 'High' // 24h + Cycle 1+2 pausedMs
      })
      .expect(200);

    const afterSeverity = await Ticket.findById(ticket._id);
    expect(afterSeverity.urgencyLevel).toBe('High');
    expect(afterSeverity.slaTotalPausedMs).toBeGreaterThanOrEqual(3500 * 1000);
    expect(afterSeverity.slaHistory).toHaveLength(1);
  });

  it('computes L2 timing strictly from actual slaBreachedAt timestamp', async () => {
    const now = new Date();
    const hour = 3600 * 1000;
    const day = 24 * hour;

    // Deadline was 5 days ago, but actual slaBreachedAt was only 1 day ago (< 3 days autoEscalationDays)
    await Ticket.create({
      ticketNumber: 'CR-2026-9810',
      category: 'Road Damage / Potholes',
      currentStatus: 'In Progress',
      urgencyLevel: 'High',
      assignedOfficerId: officer.user.userCode,
      slaWindowStartAt: new Date(now.getTime() - 6 * day),
      expectedResolutionDate: new Date(now.getTime() - 5 * day),
      slaBreachedAt: new Date(now.getTime() - 1 * day),
      escalationLevel: 1,
      subject: 'L2 from actual breach timestamp'
    });

    const sweepEarly = await runSlaSweep({ dryRun: false, now });
    expect(sweepEarly.adminEscalationsGenerated).toBe(0);

    // Now advance check time by +2.5 days (3.5 days after actual slaBreachedAt >= 3 days)
    const sweepDue = await runSlaSweep({ dryRun: false, now: new Date(now.getTime() + 2.5 * day) });
    expect(sweepDue.adminEscalationsGenerated).toBe(1);
    const escalated = await Ticket.findOne({ ticketNumber: 'CR-2026-9810' });
    expect(escalated.escalationLevel).toBe(2);
  });

  it('rolls back ticket escalation, timeline, and report actions atomically when audit commit fails during sweep', async () => {
    const now = new Date();
    const hour = 3600 * 1000;

    await Report.create({
      reportId: 'REP-2026-9820',
      ticketNumber: 'CR-2026-9820',
      title: 'Atomic rollback test',
      category: 'Road Damage / Potholes',
      description: 'Test',
      status: 'Assigned'
    });

    await Ticket.create({
      ticketNumber: 'CR-2026-9820',
      reportIds: ['REP-2026-9820'],
      category: 'Road Damage / Potholes',
      currentStatus: 'Assigned',
      urgencyLevel: 'High',
      assignedOfficerId: officer.user.userCode,
      slaWindowStartAt: new Date(now.getTime() - 25 * hour),
      expectedResolutionDate: new Date(now.getTime() - 1 * hour),
      assignmentDeadlineAt: new Date(now.getTime() - 13 * hour),
      subject: 'Atomic escalation rollback'
    });

    // Force appendAuditInSession to fail inside the transaction
    const auditService = require('../src/modules/audit/audit.service');
    const spy = jest.spyOn(auditService, 'appendAuditInSession');
    // Note: sla.service destructured appendAuditInSession, so mock AuditChainHead.updateOne to force abort
    const AuditChainHead = require('../src/modules/audit/auditChainHead.model');
    const headSpy = jest.spyOn(AuditChainHead, 'updateOne').mockRejectedValue(new Error('Simulated audit head failure'));

    const sweep = await runSlaSweep({ dryRun: false, now });
    headSpy.mockRestore();
    spy.mockRestore();

    expect(sweep.errorCount).toBe(1);
    expect(sweep.breachesGenerated).toBe(0);

    // Ticket and Report must be completely rolled back (no partial escalation)
    const ticketAfter = await Ticket.findOne({ ticketNumber: 'CR-2026-9820' });
    expect(ticketAfter.slaBreachedAt).toBeNull();
    expect(ticketAfter.escalationLevel).toBeNull();
    expect(ticketAfter.timeline).toHaveLength(0);

    const reportAfter = await Report.findOne({ reportId: 'REP-2026-9820' });
    expect(reportAfter.actionsTaken).toHaveLength(0);
    expect(await AuditLog.countDocuments({ relatedRecord: 'CR-2026-9820' })).toBe(0);
  });
});
