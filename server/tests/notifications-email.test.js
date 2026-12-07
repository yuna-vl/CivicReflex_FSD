/**
 * tests/notifications-email.test.js
 *
 * Phase 2 Notification & Email Engine Integration Suite (MongoMemoryReplSet):
 * Covers all 18 Phase 2 verification cases using mocked email transport.
 */

const { app, request, createTestUser } = require('./helpers');
const env = require('../src/config/env');
const User = require('../src/modules/users/user.model');
const Ticket = require('../src/modules/tickets/ticket.model');
const Settings = require('../src/modules/settings/settings.model');
const Notification = require('../src/modules/notifications/notification.model');
const {
  dispatchNotificationEvent
} = require('../src/modules/notifications/notifications.service');
const { renderEmailTemplate } = require('../src/modules/notifications/emailTemplates');
const { setEmailTransport } = require('../src/modules/notifications/email.service');
const {
  processNotificationJob,
  handleFailedNotificationJob
} = require('../src/workers/notificationsWorker');
const deadLetter = require('../src/queues/deadLetter');
const { runSlaSweep } = require('../src/modules/sla/sla.service');

describe('Phase 2 Notification & Email Engine Suite', () => {
  let admin;
  let deptHead;
  let officer;
  let citizenA;
  let citizenB;
  let origFlags;

  beforeEach(async () => {
    origFlags = {
      inAppNotificationsEnabled: env.inAppNotificationsEnabled,
      emailNotificationsEnabled: env.emailNotificationsEnabled,
      notificationWorkerEnabled: env.notificationWorkerEnabled
    };

    env.inAppNotificationsEnabled = true;
    env.emailNotificationsEnabled = false;
    env.notificationWorkerEnabled = false;

    setEmailTransport(null);

    admin = await createTestUser('admin');
    deptHead = await createTestUser('authority', {
      department: 'Roads and Infrastructure'
    });
    officer = await createTestUser('field_officer', {
      department: 'Roads and Infrastructure'
    });
    citizenA = await createTestUser('citizen');
    citizenB = await createTestUser('citizen');

    await Settings.create({
      highSlaHours: 24,
      mediumSlaHours: 48,
      lowSlaHours: 120,
      autoEscalationDays: 3,
      enableEmailAlerts: true
    });
  });

  afterEach(() => {
    env.inAppNotificationsEnabled = origFlags.inAppNotificationsEnabled;
    env.emailNotificationsEnabled = origFlags.emailNotificationsEnabled;
    env.notificationWorkerEnabled = origFlags.notificationWorkerEnabled;
    setEmailTransport(null);
    jest.restoreAllMocks();
  });

  const createSampleTicket = async (overrides = {}) => {
    return Ticket.create({
      ticketNumber: `TKT-2026-${Math.floor(10000 + Math.random() * 89999)}`,
      reportIds: ['REP-2026-10001'],
      source: 'manual',
      currentStatus: 'Reported',
      urgencyLevel: 'High',
      ward: 'Ward 12',
      category: 'Road Damage / Potholes',
      department: 'Roads and Infrastructure',
      subject: 'Deep pothole near main junction',
      address: 'Main Junction',
      createdBy: citizenA.user.userCode,
      assignedOfficerId: officer.user.userCode,
      submissionDate: new Date(),
      expectedResolutionDate: new Date(Date.now() + 24 * 3600 * 1000),
      slaWindowStartAt: new Date(),
      slaDurationHours: 24,
      ...overrides
    });
  };

  test('1. Notification creation via dispatchNotificationEvent', async () => {
    const ticket = await createSampleTicket();
    const res = await dispatchNotificationEvent({
      eventType: 'ticket_resolved',
      ticket,
      extra: { eventKeyPrefix: `ticket_resolved:${ticket.ticketNumber}:v1` }
    });

    expect(res.dispatched).toBe(1);
    const docs = await Notification.find({ recipientId: citizenA.user._id });
    expect(docs).toHaveLength(1);
    expect(docs[0].type).toBe('ticket_resolved');
    expect(docs[0].ticketNumber).toBe(ticket.ticketNumber);
    expect(docs[0].read).toBe(false);
  });

  test('2. Idempotency prevents duplicate notifications for same eventKey', async () => {
    const ticket = await createSampleTicket();
    const key = `ticket_resolved:${ticket.ticketNumber}:idem`;

    await dispatchNotificationEvent({
      eventType: 'ticket_resolved',
      ticket,
      extra: { eventKeyPrefix: key }
    });
    await dispatchNotificationEvent({
      eventType: 'ticket_resolved',
      ticket,
      extra: { eventKeyPrefix: key }
    });

    const docs = await Notification.find({ recipientId: citizenA.user._id });
    expect(docs).toHaveLength(1);
  });

  test('3. Recipient isolation: User A cannot view or mark User B notifications', async () => {
    const ticket = await createSampleTicket({ createdBy: citizenB.user.userCode });
    await dispatchNotificationEvent({
      eventType: 'ticket_resolved',
      ticket,
      extra: { eventKeyPrefix: `iso:${ticket.ticketNumber}` }
    });

    const bNotif = await Notification.findOne({ recipientId: citizenB.user._id });
    expect(bNotif).toBeTruthy();

    const listA = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${citizenA.token}`);
    expect(listA.status).toBe(200);
    expect(listA.body.data).toHaveLength(0);

    const markAttempt = await request(app)
      .patch(`/api/notifications/${bNotif._id}/read`)
      .set('Authorization', `Bearer ${citizenA.token}`);
    expect(markAttempt.status).toBe(404);
  });

  test('4. Pagination returns data array and pagination metadata', async () => {
    for (let i = 1; i <= 5; i += 1) {
      const ticket = await createSampleTicket({ ticketNumber: `TKT-PG-${i}` });
      await dispatchNotificationEvent({
        eventType: 'ticket_resolved',
        ticket,
        extra: { eventKeyPrefix: `pg:${i}` }
      });
    }

    const res = await request(app)
      .get('/api/notifications?page=2&limit=2')
      .set('Authorization', `Bearer ${citizenA.token}`);

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data)).toBe(true);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.pagination).toEqual({
      page: 2,
      limit: 2,
      total: 5,
      totalPages: 3,
      unreadCount: 5
    });
  });

  test('5. Unread count endpoint returns accurate unread count', async () => {
    const t1 = await createSampleTicket({ ticketNumber: 'TKT-UC-1' });
    const t2 = await createSampleTicket({ ticketNumber: 'TKT-UC-2' });
    await dispatchNotificationEvent({ eventType: 'ticket_resolved', ticket: t1, extra: { eventKeyPrefix: 'uc:1' } });
    await dispatchNotificationEvent({ eventType: 'ticket_resolved', ticket: t2, extra: { eventKeyPrefix: 'uc:2' } });

    const res = await request(app)
      .get('/api/notifications/unread-count')
      .set('Authorization', `Bearer ${citizenA.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.unreadCount).toBe(2);
  });

  test('6. Mark single notification read updates isRead and readAt', async () => {
    const ticket = await createSampleTicket({ ticketNumber: 'TKT-MR-1' });
    await dispatchNotificationEvent({ eventType: 'ticket_resolved', ticket, extra: { eventKeyPrefix: 'mr:1' } });
    const notif = await Notification.findOne({ recipientId: citizenA.user._id });

    const res = await request(app)
      .patch(`/api/notifications/${notif._id}/read`)
      .set('Authorization', `Bearer ${citizenA.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.read).toBe(true);
    expect(res.body.data.readAt).toBeTruthy();
  });

  test('7. Mark all notifications read marks all unread items for caller only', async () => {
    const t1 = await createSampleTicket({ ticketNumber: 'TKT-MA-1' });
    const t2 = await createSampleTicket({ ticketNumber: 'TKT-MA-2' });
    const tB = await createSampleTicket({ ticketNumber: 'TKT-MA-B', createdBy: citizenB.user.userCode });

    await dispatchNotificationEvent({ eventType: 'ticket_resolved', ticket: t1, extra: { eventKeyPrefix: 'ma:1' } });
    await dispatchNotificationEvent({ eventType: 'ticket_resolved', ticket: t2, extra: { eventKeyPrefix: 'ma:2' } });
    await dispatchNotificationEvent({ eventType: 'ticket_resolved', ticket: tB, extra: { eventKeyPrefix: 'ma:b' } });

    const res = await request(app)
      .patch('/api/notifications/read-all')
      .set('Authorization', `Bearer ${citizenA.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.modifiedCount).toBe(2);

    const unreadA = await Notification.countDocuments({ recipientId: citizenA.user._id, read: false });
    const unreadB = await Notification.countDocuments({ recipientId: citizenB.user._id, read: false });
    expect(unreadA).toBe(0);
    expect(unreadB).toBe(1);
  });

  test('8. Preferences GET & PATCH with Zod validation', async () => {
    const getRes = await request(app)
      .get('/api/notifications/preferences')
      .set('Authorization', `Bearer ${citizenA.token}`);
    expect(getRes.status).toBe(200);
    expect(getRes.body.data.preferredLanguage).toBe('en');

    const patchRes = await request(app)
      .patch('/api/notifications/preferences')
      .set('Authorization', `Bearer ${citizenA.token}`)
      .send({
        preferredLanguage: 'hi',
        email: false,
        categories: { slaAlerts: false }
      });
    expect(patchRes.status).toBe(200);
    expect(patchRes.body.data.preferredLanguage).toBe('hi');
    expect(patchRes.body.data.notificationPreferences.email).toBe(false);
    expect(patchRes.body.data.notificationPreferences.categories.slaAlerts).toBe(false);

    const invalidRes = await request(app)
      .patch('/api/notifications/preferences')
      .set('Authorization', `Bearer ${citizenA.token}`)
      .send({ preferredLanguage: 'fr' });
    expect(invalidRes.status).toBe(400);
  });

  test('9. Disabled email preference preserves in-app notification', async () => {
    env.emailNotificationsEnabled = true;
    const sentEmails = [];
    setEmailTransport(async (msg) => {
      sentEmails.push(msg);
      return { messageId: 'mock-1' };
    });

    await User.updateOne(
      { _id: citizenA.user._id },
      { $set: { 'notificationPreferences.email': false, 'notificationPreferences.inApp': true } }
    );

    const ticket = await createSampleTicket({ ticketNumber: 'TKT-PREF-1' });
    const res = await dispatchNotificationEvent({
      eventType: 'ticket_resolved',
      ticket,
      extra: { eventKeyPrefix: 'pref:1' }
    });

    expect(res.dispatched).toBe(1);
    expect(res.emailsSent).toBe(0);
    expect(sentEmails).toHaveLength(0);
  });

  test('10. EN and HI email templates render localized subject, HTML, and text', () => {
    const en = renderEmailTemplate({
      eventType: 'sla_breached',
      language: 'en',
      data: { ticketNumber: 'TKT-2026-9901', category: 'Water Supply', ward: 'Ward 4', status: 'Escalated' }
    });
    const hi = renderEmailTemplate({
      eventType: 'sla_breached',
      language: 'hi',
      data: { ticketNumber: 'TKT-2026-9901', category: 'Water Supply', ward: 'Ward 4', status: 'Escalated' }
    });

    expect(en.subject).toContain('TKT-2026-9901');
    expect(en.html).toContain('CivicReflex');
    expect(hi.subject).toContain('TKT-2026-9901');
    expect(hi.subject).not.toBe(en.subject);
    expect(hi.text).toContain('TKT-2026-9901');
  });

  test('11. Mocked email transport sends when enabled and excludes seed users', async () => {
    env.emailNotificationsEnabled = true;
    const sentEmails = [];
    setEmailTransport(async (msg) => {
      sentEmails.push(msg);
      return { messageId: 'mock-sent-1' };
    });

    const seedUser = await User.create({
      userCode: 'USR-SEED-999',
      name: 'Seed Citizen',
      email: 'seed@civicreflex.local',
      role: 'citizen',
      passwordHash: 'hash',
      isSeed: true
    });

    const ticket = await createSampleTicket({
      ticketNumber: 'TKT-MAIL-1',
      createdBy: citizenA.user.userCode
    });
    const seedTicket = await createSampleTicket({
      ticketNumber: 'TKT-MAIL-SEED',
      createdBy: seedUser.userCode
    });

    const r1 = await dispatchNotificationEvent({
      eventType: 'ticket_resolved',
      ticket,
      extra: { eventKeyPrefix: 'mail:real' }
    });
    const r2 = await dispatchNotificationEvent({
      eventType: 'ticket_resolved',
      ticket: seedTicket,
      extra: { eventKeyPrefix: 'mail:seed' }
    });

    expect(r1.emailsSent).toBe(1);
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0].to).toBe(citizenA.user.email);
    expect(r2.dispatched).toBe(0);
    expect(r2.emailsSent).toBe(0);
  });

  test('12. Worker provider failure marks emailDelivery failed and throws for retry', async () => {
    env.emailNotificationsEnabled = true;
    setEmailTransport(async () => {
      throw new Error('SMTP 503 temporary failure');
    });

    const notif = await Notification.create({
      recipientId: citizenA.user._id,
      type: 'ticket_resolved',
      title: 'Resolved',
      message: 'Resolved',
      ticketNumber: 'TKT-FAIL-1',
      eventKey: 'fail:1'
    });

    await expect(
      processNotificationJob({
        id: 'job-fail-1',
        data: {
          type: 'ticket_resolved',
          notificationId: String(notif._id),
          userId: String(citizenA.user._id),
          categoryKey: 'ticketUpdates',
          data: { ticketNumber: 'TKT-FAIL-1' }
        }
      })
    ).rejects.toThrow('SMTP 503 temporary failure');

    const updated = await Notification.findById(notif._id);
    expect(updated.emailDelivery.status).toBe('failed');
    expect(updated.emailDelivery.lastError).toContain('SMTP 503');
  });

  test('13. Retry attempt increments emailDelivery.attempts and succeeds on recovery', async () => {
    env.emailNotificationsEnabled = true;
    let callCount = 0;
    setEmailTransport(async () => {
      callCount += 1;
      if (callCount === 1) throw new Error('Transient error');
      return { messageId: 'recovered-1' };
    });

    const notif = await Notification.create({
      recipientId: citizenA.user._id,
      type: 'ticket_resolved',
      title: 'Resolved',
      message: 'Resolved',
      ticketNumber: 'TKT-RETRY-1',
      eventKey: 'retry:1'
    });

    const job = {
      id: 'job-retry-1',
      data: {
        type: 'ticket_resolved',
        notificationId: String(notif._id),
        userId: String(citizenA.user._id),
        categoryKey: 'ticketUpdates',
        data: { ticketNumber: 'TKT-RETRY-1' }
      }
    };

    await expect(processNotificationJob(job)).rejects.toThrow('Transient error');
    const result = await processNotificationJob(job);

    expect(result.status).toBe('sent');
    const updated = await Notification.findById(notif._id);
    expect(updated.emailDelivery.status).toBe('sent');
    expect(updated.emailDelivery.attempts).toBe(2);
  });

  test('14. Exhausted worker job routes to DLQ', async () => {
    const dlqSpy = jest.spyOn(deadLetter, 'routeToDlq').mockResolvedValue(undefined);
    const job = {
      id: 'job-dlq-1',
      attemptsMade: 3,
      opts: { attempts: 3 },
      data: { type: 'ticket_resolved', userId: String(citizenA.user._id) }
    };

    const res = await handleFailedNotificationJob(job, new Error('Permanent SMTP error'));
    expect(res.isExhausted).toBe(true);
    expect(dlqSpy).toHaveBeenCalledTimes(1);
    expect(dlqSpy).toHaveBeenCalledWith(job, expect.any(Error));
  });

  test('15. Concurrent notification dispatches remain idempotent without duplicates', async () => {
    const ticket = await createSampleTicket({ ticketNumber: 'TKT-CONC-1' });
    const key = 'conc:tkt-1';

    await Promise.all([
      dispatchNotificationEvent({ eventType: 'ticket_resolved', ticket, extra: { eventKeyPrefix: key } }),
      dispatchNotificationEvent({ eventType: 'ticket_resolved', ticket, extra: { eventKeyPrefix: key } }),
      dispatchNotificationEvent({ eventType: 'ticket_resolved', ticket, extra: { eventKeyPrefix: key } })
    ]);

    const docs = await Notification.find({ recipientId: citizenA.user._id, ticketNumber: 'TKT-CONC-1' });
    expect(docs).toHaveLength(1);
  });

  test('16. SLA sweep dispatches L0 warning, L1 breach, and L2 escalation notifications', async () => {
    const now = Date.now();
    // L0 ticket: 90% elapsed (22h of 24h)
    await createSampleTicket({
      ticketNumber: 'TKT-SLA-L0',
      slaWindowStartAt: new Date(now - 22 * 3600 * 1000),
      expectedResolutionDate: new Date(now + 2 * 3600 * 1000),
      slaDurationHours: 24
    });
    // L1 ticket: breached 2h ago
    await createSampleTicket({
      ticketNumber: 'TKT-SLA-L1',
      slaWindowStartAt: new Date(now - 26 * 3600 * 1000),
      expectedResolutionDate: new Date(now - 2 * 3600 * 1000),
      slaDurationHours: 24
    });
    // L2 ticket: breached 4 days ago (> autoEscalationDays=3), already L1
    await createSampleTicket({
      ticketNumber: 'TKT-SLA-L2',
      slaWindowStartAt: new Date(now - 120 * 3600 * 1000),
      expectedResolutionDate: new Date(now - 96 * 3600 * 1000),
      slaDurationHours: 24,
      escalationLevel: 1,
      slaBreachedAt: new Date(now - 96 * 3600 * 1000)
    });

    const sweep = await runSlaSweep({ dryRun: false });
    expect(sweep.warningsGenerated).toBe(1);
    expect(sweep.breachesGenerated).toBe(1);
    expect(sweep.adminEscalationsGenerated).toBe(1);

    const warnNotifs = await Notification.find({ type: 'sla_warning', ticketNumber: 'TKT-SLA-L0' });
    const breachNotifs = await Notification.find({ type: 'sla_breached', ticketNumber: 'TKT-SLA-L1' });
    const escNotifs = await Notification.find({ type: 'sla_escalation', ticketNumber: 'TKT-SLA-L2' });

    expect(warnNotifs.length).toBeGreaterThanOrEqual(1);
    expect(breachNotifs.length).toBeGreaterThanOrEqual(2); // officer + deptHead/admin
    expect(escNotifs.length).toBeGreaterThanOrEqual(2);
  });

  test('17. Anonymous report privacy: templates exclude coordinates, private notes, and reporter identity', () => {
    const rendered = renderEmailTemplate({
      eventType: 'report_verified',
      language: 'en',
      data: {
        ticketNumber: 'TKT-ANON-1',
        reportNumber: 'REP-ANON-1',
        category: 'Sanitation',
        ward: 'Ward 7',
        isAnonymous: true,
        reporterName: 'Secret Name',
        reporterEmail: 'secret@example.com',
        coordinates: [77.5946, 12.9716],
        privateNotes: 'Internal officer-only note'
      }
    });

    expect(rendered.html).not.toContain('Secret Name');
    expect(rendered.html).not.toContain('secret@example.com');
    expect(rendered.html).not.toContain('77.5946');
    expect(rendered.html).not.toContain('Internal officer-only note');
    expect(rendered.text).not.toContain('Secret Name');
    expect(rendered.text).not.toContain('Internal officer-only note');
  });

  test('18. Unauthorized access to /api/notifications/* returns 401', async () => {
    const r1 = await request(app).get('/api/notifications');
    const r2 = await request(app).get('/api/notifications/unread-count');
    const r3 = await request(app).patch('/api/notifications/read-all');
    const r4 = await request(app).get('/api/notifications/preferences');

    expect(r1.status).toBe(401);
    expect(r2.status).toBe(401);
    expect(r3.status).toBe(401);
    expect(r4.status).toBe(401);
  });
});
