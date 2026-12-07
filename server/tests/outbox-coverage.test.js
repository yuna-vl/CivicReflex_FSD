/**
 * tests/outbox-coverage.test.js
 *
 * Complete Transactional Notification Outbox Coverage & Reliability Suite:
 * Covers all 10 required outbox crash-recovery, rollback, lease-expiry,
 * concurrent worker, DLQ, Redis-unavailable, and deduplication scenarios.
 */

const { app, request, createTestUser } = require('./helpers');
const env = require('../src/config/env');
const Category = require('../src/modules/categories/category.model');
const Settings = require('../src/modules/settings/settings.model');
const Report = require('../src/modules/reports/report.model');
const Ticket = require('../src/modules/tickets/ticket.model');
const AuditLog = require('../src/modules/audit/auditLog.model');
const Notification = require('../src/modules/notifications/notification.model');
const NotificationOutbox = require('../src/modules/notifications/notificationOutbox.model');
const {
  processPendingOutboxEvents,
  deliverOutboxEventPostCommit
} = require('../src/modules/notifications/outbox.service');
const producers = require('../src/queues/producers');
const deadLetter = require('../src/queues/deadLetter');

describe('Complete Transactional Notification Outbox Coverage Suite', () => {
  let admin;
  let authority;
  let officer;
  let citizen;
  let origFlags;

  beforeEach(async () => {
    origFlags = {
      outboxProcessorEnabled: env.outboxProcessorEnabled,
      inAppNotificationsEnabled: env.inAppNotificationsEnabled,
      emailNotificationsEnabled: env.emailNotificationsEnabled,
      notificationWorkerEnabled: env.notificationWorkerEnabled
    };

    env.outboxProcessorEnabled = false;
    env.inAppNotificationsEnabled = true;
    env.emailNotificationsEnabled = false;
    env.notificationWorkerEnabled = false;

    await Promise.all([
      Report.init(),
      Ticket.init(),
      NotificationOutbox.init(),
      Notification.init()
    ]);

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
      autoEscalationDays: 3,
      enableEmailAlerts: false
    });
  });

  afterEach(() => {
    env.outboxProcessorEnabled = origFlags.outboxProcessorEnabled;
    env.inAppNotificationsEnabled = origFlags.inAppNotificationsEnabled;
    env.emailNotificationsEnabled = origFlags.emailNotificationsEnabled;
    env.notificationWorkerEnabled = origFlags.notificationWorkerEnabled;
    jest.restoreAllMocks();
  });

  const submitSampleReport = async () => {
    const res = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        title: 'Waterlogged pothole near market',
        category: 'Road Damage / Potholes',
        description: 'Deep pothole near bus bay',
        location: 'Market Road',
        landmark: 'Bus Bay 2',
        latitude: 12.9716,
        longitude: 77.5946
      });
    expect(res.status).toBe(201);
    return res.body.data;
  };

  test('1. Report submission followed by simulated process crash recovers via outbox', async () => {
    env.outboxProcessorEnabled = true; // Defers post-commit dispatch (simulates crash before dispatch)
    const { reportId } = await submitSampleReport();

    const outbox = await NotificationOutbox.findOne({
      idempotencyKey: `report_submitted:${reportId}`
    });
    expect(outbox).toBeTruthy();
    expect(outbox.status).toBe('pending');
    expect(await Notification.countDocuments({ recipientId: citizen.user._id })).toBe(0);

    const stats = await processPendingOutboxEvents({ workerId: 'crash-rec-1' });
    expect(stats.dispatched).toBe(1);
    expect(await Notification.countDocuments({ recipientId: citizen.user._id, type: 'report_submitted' })).toBe(1);
  });

  test('2. Ticket assignment followed by simulated process crash recovers via outbox', async () => {
    const { ticketNumber } = await submitSampleReport();
    env.outboxProcessorEnabled = true;

    const assignRes = await request(app)
      .post(`/api/tickets/${ticketNumber}/assign`)
      .set('Authorization', `Bearer ${authority.token}`)
      .send({
        department: 'Roads and Infrastructure',
        officerId: officer.userCode,
        officerName: officer.user.name
      });
    expect(assignRes.status).toBe(200);

    const outbox = await NotificationOutbox.findOne({ eventType: 'ticket_assigned' });
    expect(outbox).toBeTruthy();
    expect(outbox.status).toBe('pending');

    const stats = await processPendingOutboxEvents({ workerId: 'crash-rec-2' });
    expect(stats.dispatched).toBe(1);

    const officerNotifs = await Notification.countDocuments({
      recipientId: officer.user._id,
      type: 'ticket_assigned'
    });
    const citizenNotifs = await Notification.countDocuments({
      recipientId: citizen.user._id,
      type: 'ticket_assigned'
    });
    expect(officerNotifs).toBe(1);
    expect(citizenNotifs).toBe(1);
  });

  test('3. Ticket resolution and reopening persist and deliver outbox events cleanly', async () => {
    const { ticketNumber } = await submitSampleReport();

    await request(app)
      .post(`/api/tickets/${ticketNumber}/assign`)
      .set('Authorization', `Bearer ${authority.token}`)
      .send({
        department: 'Roads and Infrastructure',
        officerId: officer.userCode,
        officerName: officer.user.name
      })
      .expect(200);

    await request(app)
      .patch(`/api/tickets/${ticketNumber}/status`)
      .set('Authorization', `Bearer ${officer.token}`)
      .send({ status: 'In Progress', note: 'Repairing' })
      .expect(200);

    await request(app)
      .patch(`/api/tickets/${ticketNumber}/status`)
      .set('Authorization', `Bearer ${officer.token}`)
      .send({ status: 'Resolved', note: 'Patched' })
      .expect(200);

    await request(app)
      .patch(`/api/tickets/${ticketNumber}/status`)
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({ status: 'Reopened - Under Investigation', note: 'Still sinking' })
      .expect(200);

    const resolvedNotifs = await Notification.countDocuments({
      recipientId: citizen.user._id,
      type: 'ticket_resolved'
    });
    const reopenedNotifs = await Notification.countDocuments({
      recipientId: citizen.user._id,
      type: 'ticket_reopened'
    });
    expect(resolvedNotifs).toBe(1);
    expect(reopenedNotifs).toBe(1);
  });

  test('4. Admin-triggered moderation notifications (clarify & reject) use transactional outbox', async () => {
    const { reportId } = await submitSampleReport();
    env.outboxProcessorEnabled = true;

    await request(app)
      .post(`/api/admin/moderation/${reportId}/decision`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'clarify', reason: 'Please upload clearer photo' })
      .expect(200);

    await request(app)
      .post(`/api/admin/moderation/${reportId}/decision`)
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ action: 'reject', reason: 'Duplicate spam report' })
      .expect(200);

    const pending = await NotificationOutbox.find({ status: 'pending' });
    expect(pending.map((p) => p.eventType).sort()).toEqual([
      'clarification_requested',
      'report_rejected'
    ]);

    const stats = await processPendingOutboxEvents();
    expect(stats.dispatched).toBe(2);
  });

  test('5. Transaction rolls back business changes and audit when outbox creation fails', async () => {
    jest.spyOn(NotificationOutbox, 'findOneAndUpdate').mockRejectedValueOnce(
      new Error('Simulated outbox write failure')
    );

    const res = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        title: 'Rollback test report',
        category: 'Road Damage / Potholes',
        description: 'Should roll back completely',
        location: 'Test Lane',
        landmark: 'Test Gate'
      });

    expect(res.status).toBe(500);
    expect(await Report.countDocuments({ title: 'Rollback test report' })).toBe(0);
    expect(await Ticket.countDocuments({ subject: 'Rollback test report' })).toBe(0);
    expect(await AuditLog.countDocuments({ action: 'GRIEVANCE_LODGED' })).toBe(0);
  });

  test('6. Concurrent outbox workers never double-process an active event', async () => {
    env.outboxProcessorEnabled = true;
    await submitSampleReport();

    const [s1, s2, s3] = await Promise.all([
      processPendingOutboxEvents({ workerId: 'worker-a' }),
      processPendingOutboxEvents({ workerId: 'worker-b' }),
      processPendingOutboxEvents({ workerId: 'worker-c' })
    ]);

    expect(s1.dispatched + s2.dispatched + s3.dispatched).toBe(1);
    expect(await Notification.countDocuments({ recipientId: citizen.user._id, type: 'report_submitted' })).toBe(1);
  });

  test('7. Expired lease recovery reclaims stuck processing records after worker crash', async () => {
    const staleDate = new Date(Date.now() - 10 * 60 * 1000); // 10 minutes ago (> 5 min lease)
    await NotificationOutbox.create({
      eventId: 'OUT-STALE-1',
      idempotencyKey: 'stale-lease-1',
      eventType: 'report_submitted',
      payload: {
        eventType: 'report_submitted',
        report: { reportNumber: 'REP-STALE-1', reporterId: citizen.userCode, category: 'Roads' },
        extra: { eventKeyPrefix: 'stale-lease-1' }
      },
      status: 'processing',
      lockedAt: staleDate,
      lockedBy: 'dead-worker-99'
    });

    const stats = await processPendingOutboxEvents({ workerId: 'recovery-worker' });
    expect(stats.dispatched).toBe(1);

    const recovered = await NotificationOutbox.findOne({ eventId: 'OUT-STALE-1' });
    expect(recovered.status).toBe('dispatched');
    expect(recovered.lockedBy).toBeNull();
    expect(await Notification.countDocuments({ recipientId: citizen.user._id })).toBe(1);
  });

  test('8. Retry scheduling with exponential backoff and DLQ routing on maxAttempts', async () => {
    const dlqSpy = jest.spyOn(deadLetter, 'routeToDlq').mockResolvedValue(undefined);
    const failDisp = jest.fn().mockRejectedValue(new Error('Transient network error'));

    await NotificationOutbox.create({
      eventId: 'OUT-BACKOFF-1',
      idempotencyKey: 'backoff-1',
      eventType: 'ticket_resolved',
      payload: { eventType: 'ticket_resolved', ticket: { ticketNumber: 'CR-BF-1' } },
      status: 'pending',
      attempts: 0,
      maxAttempts: 2,
      nextRetryAt: new Date(Date.now() - 1000)
    });

    // Attempt 1 -> scheduled for backoff retry
    const r1 = await processPendingOutboxEvents({ dispatcher: failDisp });
    expect(r1.retried).toBe(1);
    expect(dlqSpy).not.toHaveBeenCalled();

    const after1 = await NotificationOutbox.findOne({ eventId: 'OUT-BACKOFF-1' });
    expect(after1.status).toBe('failed');
    expect(after1.attempts).toBe(1);
    expect(after1.nextRetryAt.getTime()).toBeGreaterThan(Date.now());

    // Fast-forward nextRetryAt -> Attempt 2 exhausts maxAttempts and routes to DLQ
    await NotificationOutbox.updateOne(
      { eventId: 'OUT-BACKOFF-1' },
      { $set: { nextRetryAt: new Date(Date.now() - 1000) } }
    );
    const r2 = await processPendingOutboxEvents({ dispatcher: failDisp });
    expect(r2.dlqRouted).toBe(1);
    expect(dlqSpy).toHaveBeenCalledTimes(1);
  });

  test('9. Redis unavailable does not silently destroy pending outbox or in-app notifications', async () => {
    env.emailNotificationsEnabled = true;
    env.notificationWorkerEnabled = true;
    jest.spyOn(producers, 'enqueueNotification').mockRejectedValue(new Error('Redis connection refused'));

    const { reportId } = await submitSampleReport();
    const outbox = await NotificationOutbox.findOne({
      idempotencyKey: `report_submitted:${reportId}`
    });
    expect(outbox).toBeTruthy();
    expect(await Notification.countDocuments({ recipientId: citizen.user._id, type: 'report_submitted' })).toBe(1);
  });

  test('10. Duplicate prevention across deliverOutboxEventPostCommit and processPendingOutboxEvents', async () => {
    env.outboxProcessorEnabled = true;
    const { reportId } = await submitSampleReport();
    const key = `report_submitted:${reportId}`;

    // Re-enable post-commit and race it against processPendingOutboxEvents
    env.outboxProcessorEnabled = false;
    await Promise.all([
      deliverOutboxEventPostCommit(key),
      processPendingOutboxEvents({ workerId: 'race-worker' })
    ]);

    expect(await Notification.countDocuments({ recipientId: citizen.user._id, type: 'report_submitted' })).toBe(1);
  });
});
