/**
 * tests/hardening-e2e.test.js
 *
 * Final Hardening & Controlled Rollout Preparation Suite:
 * - Transactional NotificationOutbox crash recovery, multi-worker lease safety, retry & DLQ routing
 * - Admin monitoring APIs (/api/admin/sla-health, /api/admin/queues/dlq, /api/admin/notifications/delivery)
 * - Redis-unavailable graceful DLQ fallback
 * - End-to-End Citizen -> Officer -> Authority -> Admin journey + AuditChain integrity
 */

const { app, request, createTestUser } = require('./helpers');
const env = require('../src/config/env');
const Category = require('../src/modules/categories/category.model');
const Settings = require('../src/modules/settings/settings.model');
const Report = require('../src/modules/reports/report.model');
const Ticket = require('../src/modules/tickets/ticket.model');
const Notification = require('../src/modules/notifications/notification.model');
const NotificationOutbox = require('../src/modules/notifications/notificationOutbox.model');
const { processPendingOutboxEvents } = require('../src/modules/notifications/outbox.service');
const { mergeDuplicateReport } = require('../src/modules/duplicates/duplicates.service');
const { runSlaSweep } = require('../src/modules/sla/sla.service');
const { verifyChain } = require('../src/modules/audit/audit.service');
const deadLetter = require('../src/queues/deadLetter');

describe('Final Hardening, Outbox & E2E Suite', () => {
  let admin;
  let authority;
  let officer;
  let citizenA;
  let citizenB;
  let origFlags;

  beforeEach(async () => {
    origFlags = {
      outboxProcessorEnabled: env.outboxProcessorEnabled,
      duplicateDetectionEnabled: env.duplicateDetectionEnabled,
      inAppNotificationsEnabled: env.inAppNotificationsEnabled,
      emailNotificationsEnabled: env.emailNotificationsEnabled
    };

    env.outboxProcessorEnabled = false;
    env.duplicateDetectionEnabled = true;
    env.inAppNotificationsEnabled = true;
    env.emailNotificationsEnabled = false;

    await Report.init();

    admin = await createTestUser('admin');
    authority = await createTestUser('authority');
    officer = await createTestUser('field_officer', { department: 'Roads and Infrastructure' });
    citizenA = await createTestUser('citizen');
    citizenB = await createTestUser('citizen');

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
      autoEscalationDays: 3,
      enableEmailAlerts: false
    });
  });

  afterEach(() => {
    env.outboxProcessorEnabled = origFlags.outboxProcessorEnabled;
    env.duplicateDetectionEnabled = origFlags.duplicateDetectionEnabled;
    env.inAppNotificationsEnabled = origFlags.inAppNotificationsEnabled;
    env.emailNotificationsEnabled = origFlags.emailNotificationsEnabled;
    jest.restoreAllMocks();
  });

  test('1. Outbox crash recovery: committed merge recovers pending outbox notification idempotently', async () => {
    // Simulate outbox processor mode so post-commit dispatch does not run inline (simulating crash after commit)
    env.outboxProcessorEnabled = true;

    const r1 = await Report.create({
      reportId: 'REP-OUT-1',
      ticketNumber: 'CR-OUT-1',
      title: 'Broken road near park',
      category: 'Road Damage / Potholes',
      description: 'Large crater',
      location: 'Ward 10',
      wardNumber: 'Ward 10',
      geo: { type: 'Point', coordinates: [77.6066, 12.9756] },
      createdBy: citizenA.userCode
    });
    const r2 = await Report.create({
      reportId: 'REP-OUT-2',
      ticketNumber: 'CR-OUT-2',
      title: 'Crater near park gate',
      category: 'Road Damage / Potholes',
      description: 'Same crater',
      location: 'Ward 10',
      wardNumber: 'Ward 10',
      geo: { type: 'Point', coordinates: [77.6066, 12.9757] },
      createdBy: citizenB.userCode
    });

    await Ticket.create({
      ticketNumber: 'CR-OUT-1',
      reportIds: ['REP-OUT-1'],
      category: 'Road Damage / Potholes',
      subject: r1.title,
      createdBy: citizenA.userCode
    });
    await Ticket.create({
      ticketNumber: 'CR-OUT-2',
      reportIds: ['REP-OUT-2'],
      category: 'Road Damage / Potholes',
      subject: r2.title,
      createdBy: citizenB.userCode
    });

    const mergeRec = await mergeDuplicateReport(
      { canonicalReportId: r1.reportId, duplicateReportId: r2.reportId, reason: 'Crash recovery test' },
      authority.user
    );

    // Outbox record committed in same transaction as pending, no notification yet
    const outboxBefore = await NotificationOutbox.findOne({
      idempotencyKey: `duplicate_merged:${mergeRec.mergeId}`
    });
    expect(outboxBefore).toBeTruthy();
    expect(outboxBefore.status).toBe('pending');
    expect(await Notification.countDocuments({ recipientId: citizenB.user._id })).toBe(0);

    // Outbox processor recovers after restart
    const procStats = await processPendingOutboxEvents({ workerId: 'recovery-worker-1' });
    expect(procStats.dispatched).toBe(1);

    const outboxAfter = await NotificationOutbox.findById(outboxBefore._id);
    expect(outboxAfter.status).toBe('dispatched');
    expect(await Notification.countDocuments({ recipientId: citizenB.user._id })).toBe(1);

    // Re-running processor creates zero duplicates
    const secondRun = await processPendingOutboxEvents({ workerId: 'recovery-worker-2' });
    expect(secondRun.scanned).toBe(0);
    expect(await Notification.countDocuments({ recipientId: citizenB.user._id })).toBe(1);
  });

  test('2. Outbox multi-worker lease safety, transient retry, and DLQ routing', async () => {
    const dlqSpy = jest.spyOn(deadLetter, 'routeToDlq').mockResolvedValue(undefined);

    await NotificationOutbox.create({
      eventId: 'OUT-RETRY-1',
      idempotencyKey: 'retry-key-1',
      eventType: 'ticket_resolved',
      payload: { eventType: 'ticket_resolved', ticket: { ticketNumber: 'CR-999' } },
      status: 'pending',
      attempts: 4,
      maxAttempts: 5,
      nextRetryAt: new Date(Date.now() - 1000)
    });

    const failingDispatcher = jest.fn().mockRejectedValue(new Error('Downstream failure'));

    // Concurrent workers attempt to lease the single event; only 1 leases it
    const [s1, s2] = await Promise.all([
      processPendingOutboxEvents({ workerId: 'w1', dispatcher: failingDispatcher }),
      processPendingOutboxEvents({ workerId: 'w2', dispatcher: failingDispatcher })
    ]);

    expect(s1.scanned + s2.scanned).toBe(1);
    expect(s1.dlqRouted + s2.dlqRouted).toBe(1);
    expect(dlqSpy).toHaveBeenCalledTimes(1);

    const rec = await NotificationOutbox.findOne({ eventId: 'OUT-RETRY-1' });
    expect(rec.status).toBe('failed');
    expect(rec.attempts).toBe(5);
    expect(rec.nextRetryAt).toBeNull();
  });

  test('3. Admin monitoring APIs enforce admin RBAC and handle Redis unavailability safely', async () => {
    await runSlaSweep({ dryRun: false });

    // Non-admin rejected with 403
    const citRes = await request(app)
      .get('/api/admin/sla-health')
      .set('Authorization', `Bearer ${citizenA.token}`);
    expect(citRes.status).toBe(403);

    const authRes = await request(app)
      .get('/api/admin/notifications/delivery')
      .set('Authorization', `Bearer ${authority.token}`);
    expect(authRes.status).toBe(403);

    // Admin gets SLA health
    const slaRes = await request(app)
      .get('/api/admin/sla-health')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(slaRes.status).toBe(200);
    expect(slaRes.body.data.health).toBeDefined();
    expect(slaRes.body.data.sweepLogs.length).toBeGreaterThanOrEqual(1);

    // Admin gets notification delivery report without PII
    const delivRes = await request(app)
      .get('/api/admin/notifications/delivery')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(delivRes.status).toBe(200);
    expect(delivRes.body.data.emailSummary).toBeDefined();
    expect(delivRes.body.data.outboxSummary).toBeDefined();

    // Admin DLQ handles Redis failure gracefully
    jest.spyOn(deadLetter, 'listDeadLetterJobs').mockRejectedValueOnce(new Error('Redis offline'));
    const dlqRes = await request(app)
      .get('/api/admin/queues/dlq')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(dlqRes.status).toBe(200);
    expect(dlqRes.body.data.available).toBe(false);
    expect(dlqRes.body.data.items).toEqual([]);
  });

  test('4. End-to-End multi-role journey preserves privacy, SLA, notifications, and audit chain', async () => {
    // Citizen A submits report
    const repRes = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${citizenA.token}`)
      .send({
        title: 'Streetlight pole damaged on 100ft road',
        category: 'Road Damage / Potholes',
        description: 'Pole leaning dangerously',
        location: '100ft Road Indiranagar',
        landmark: 'Near Metro',
        latitude: 12.9784,
        longitude: 77.6408,
        isAnonymous: true
      });
    expect(repRes.status).toBe(201);
    const { reportId, ticketNumber } = repRes.body.data;

    // Citizen B checks duplicate candidates -> gets safe public summary, NO coordinates
    const candRes = await request(app)
      .post('/api/duplicates/candidates')
      .set('Authorization', `Bearer ${citizenB.token}`)
      .send({
        longitude: 77.6408,
        latitude: 12.97845,
        category: 'Road Damage / Potholes'
      });
    expect(candRes.status).toBe(200);
    expect(candRes.body.data.candidates).toHaveLength(1);
    expect(candRes.body.data.candidates[0].reportId).toBe(reportId);
    expect(candRes.body.data.candidates[0].geo).toBeUndefined();
    expect(candRes.body.data.candidates[0].createdBy).toBeUndefined();

    // Admin requests clarification via moderation (pauses SLA), then Authority assigns -> Officer resolves
    const pausedRes = await request(app)
      .post(`/api/admin/moderation/${reportId}/decision`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'clarify', reason: 'Need photo of base' });
    expect(pausedRes.status).toBe(200);

    const pausedTicket = await Ticket.findOne({ ticketNumber });
    expect(pausedTicket.slaPausedAt).toBeTruthy();

    // Admin approves after clarification (resumes SLA back to Reported)
    await request(app)
      .post(`/api/admin/moderation/${reportId}/decision`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'approve', reason: 'Clarification received' })
      .expect(200);

    // Authority assigns ticket to officer
    const assignRes = await request(app)
      .post(`/api/tickets/${ticketNumber}/assign`)
      .set('Authorization', `Bearer ${authority.token}`)
      .send({
        department: 'Roads and Infrastructure',
        officerId: officer.userCode,
        officerName: officer.user.name
      });
    expect(assignRes.status).toBe(200);

    await request(app)
      .patch(`/api/tickets/${ticketNumber}/status`)
      .set('Authorization', `Bearer ${officer.token}`)
      .send({ status: 'In Progress', note: 'Photo received, inspecting site' })
      .expect(200);

    await request(app)
      .patch(`/api/tickets/${ticketNumber}/status`)
      .set('Authorization', `Bearer ${officer.token}`)
      .send({ status: 'Resolved', note: 'Pole replaced' })
      .expect(200);

    // Citizen A reads notifications and updates preferences
    const notifList = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${citizenA.token}`);
    expect(notifList.status).toBe(200);
    expect(notifList.body.data.length).toBeGreaterThanOrEqual(1);

    const prefRes = await request(app)
      .patch('/api/notifications/preferences')
      .set('Authorization', `Bearer ${citizenA.token}`)
      .send({ preferredLanguage: 'hi', email: false });
    expect(prefRes.status).toBe(200);
    expect(prefRes.body.data.preferredLanguage).toBe('hi');

    // Admin verifies audit chain integrity
    const verifyRes = await request(app)
      .get('/api/admin/audit-logs/verify')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(verifyRes.status).toBe(200);
    const chain = await verifyChain();
    expect(chain.status).toBe('intact');
  });
});
