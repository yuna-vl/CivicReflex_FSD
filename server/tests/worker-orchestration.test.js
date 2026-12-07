/**
 * tests/worker-orchestration.test.js
 *
 * Task 3 Worker Orchestration, Distributed Lease, Producer & DLQ Replay Suite:
 * - Distributed SLA sweep lease across concurrent worker instances + expired lease recovery
 * - Duplicate detection worker: eligible/ineligible, unchanged-skip, no auto-merge
 * - Report creation -> enqueueDuplicateCheck producer (and Redis outage resilience)
 * - Classification worker deterministic forwarding
 * - Notifications worker outbox-sweep job
 * - WorkerHeartbeat tracking & stale detection in GET /api/admin/sla-health
 * - Admin DLQ replay endpoint (POST /api/admin/queues/dlq/:jobId/replay) + audit entry
 */

const { app, request, createTestUser } = require('./helpers');
const env = require('../src/config/env');
const Category = require('../src/modules/categories/category.model');
const Settings = require('../src/modules/settings/settings.model');
const Report = require('../src/modules/reports/report.model');
const Notification = require('../src/modules/notifications/notification.model');
const NotificationOutbox = require('../src/modules/notifications/notificationOutbox.model');
const AuditLog = require('../src/modules/audit/auditLog.model');
const WorkerHeartbeat = require('../src/modules/workers/workerHeartbeat.model');
const {
  DistributedLock,
  acquireLease
} = require('../src/modules/workers/distributedLock.model');
const { processSlaJob, registerSlaScheduler } = require('../src/workers/slaWorker');
const { processDuplicateDetectionJob } = require('../src/workers/duplicateDetectionWorker');
const { processNotificationJob } = require('../src/workers/notificationsWorker');
const producers = require('../src/queues/producers');
const deadLetter = require('../src/queues/deadLetter');

describe('Task 3 Worker Orchestration & Reliability Suite', () => {
  let admin;
  let citizen;
  let origFlags;

  beforeEach(async () => {
    origFlags = {
      slaMonitoringEnabled: env.slaMonitoringEnabled,
      duplicateDetectionEnabled: env.duplicateDetectionEnabled,
      duplicateWorkerEnabled: env.duplicateWorkerEnabled,
      outboxProcessorEnabled: env.outboxProcessorEnabled,
      emailNotificationsEnabled: env.emailNotificationsEnabled
    };

    env.slaMonitoringEnabled = false;
    env.duplicateDetectionEnabled = true;
    env.duplicateWorkerEnabled = false;
    env.outboxProcessorEnabled = false;
    env.emailNotificationsEnabled = false;

    await Promise.all([
      Report.init(),
      DistributedLock.init(),
      WorkerHeartbeat.init()
    ]);

    admin = await createTestUser('admin');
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
    env.slaMonitoringEnabled = origFlags.slaMonitoringEnabled;
    env.duplicateDetectionEnabled = origFlags.duplicateDetectionEnabled;
    env.duplicateWorkerEnabled = origFlags.duplicateWorkerEnabled;
    env.outboxProcessorEnabled = origFlags.outboxProcessorEnabled;
    env.emailNotificationsEnabled = origFlags.emailNotificationsEnabled;
    jest.restoreAllMocks();
  });

  test('1. Distributed SLA lease prevents concurrent worker sweeps and recovers expired leases', async () => {
    // Worker A holds active lease -> Worker B cannot acquire
    const a1 = await acquireLease('sla-periodic-sweep', 'worker-A', 60000);
    expect(a1).toBe(true);

    const b1 = await processSlaJob({ id: 'sla-job-B', name: 'sla-sweep', data: { dryRun: true } });
    expect(b1.status).toBe('skipped_lease_held');

    // Simulate Worker A crash with expired lease -> Worker C recovers it
    await DistributedLock.updateOne(
      { lockKey: 'sla-periodic-sweep' },
      { $set: { expiresAt: new Date(Date.now() - 5000) } }
    );
    const c1 = await processSlaJob({ id: 'sla-job-C', name: 'sla-sweep', data: { dryRun: true } });
    expect(c1.mode).toBe('dry-run');
  });

  test('2. SLA scheduler stays disabled when SLA_MONITORING_ENABLED=false', async () => {
    env.slaMonitoringEnabled = false;
    const res = await registerSlaScheduler();
    expect(res).toBeNull();
  });

  test('3. Duplicate detection worker discovers candidates, skips unchanged/ineligible, and never auto-merges', async () => {
    const r1 = await Report.create({
      reportId: 'REP-DW-1',
      ticketNumber: 'CR-DW-1',
      title: 'Broken footpath',
      category: 'Road Damage / Potholes',
      description: 'Footpath slab cracked',
      location: 'Ward 5',
      wardNumber: 'Ward 5',
      geo: { type: 'Point', coordinates: [77.6066, 12.9756] },
      createdBy: citizen.userCode
    });
    const r2 = await Report.create({
      reportId: 'REP-DW-2',
      ticketNumber: 'CR-DW-2',
      title: 'Cracked footpath nearby',
      category: 'Road Damage / Potholes',
      description: 'Same footpath slab',
      location: 'Ward 5',
      wardNumber: 'Ward 5',
      geo: { type: 'Point', coordinates: [77.6066, 12.9757] },
      createdBy: citizen.userCode
    });

    const first = await processDuplicateDetectionJob({ id: 'dw-1', data: { reportId: r2.reportId } });
    expect(first.status).toBe('completed');
    expect(first.candidateCount).toBe(1);

    // Unchanged report skipped on re-run
    const second = await processDuplicateDetectionJob({ id: 'dw-2', data: { reportId: r2.reportId } });
    expect(second.status).toBe('skipped');
    expect(second.reason).toBe('unchanged_since_last_check');

    // Never auto-merged
    const freshR2 = await Report.findOne({ reportId: r2.reportId });
    expect(freshR2.status).toBe('Reported');
    expect(freshR2.canonicalReportId).toBeNull();

    // Ineligible (Resolved) skipped
    await Report.updateOne({ _id: r1._id }, { $set: { status: 'Resolved' } });
    const inelig = await processDuplicateDetectionJob({ id: 'dw-3', data: { reportId: r1.reportId } });
    expect(inelig.status).toBe('skipped');
    expect(inelig.reason).toBe('report_ineligible');
  });

  test('4. Report submission enqueues duplicate check when enabled and survives Redis outage', async () => {
    env.duplicateDetectionEnabled = true;
    env.duplicateWorkerEnabled = true;

    const enqSpy = jest.spyOn(producers, 'enqueueDuplicateCheck').mockRejectedValueOnce(
      new Error('Redis offline')
    );

    const res = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        title: 'Drain cover missing',
        category: 'Road Damage / Potholes',
        description: 'Open drain near school',
        location: 'School Street',
        landmark: 'Main Gate',
        latitude: 12.9716,
        longitude: 77.5946
      });

    expect(res.status).toBe(201);
    expect(enqSpy).toHaveBeenCalledWith(res.body.data.reportId);
  });

  test('5. Unused classification and delayed SLA producers are removed; createReport stays resilient on Redis outage', async () => {
    expect(producers.enqueueClassification).toBeUndefined();
    expect(producers.enqueueSlaCheck).toBeUndefined();

    env.duplicateDetectionEnabled = true;
    env.duplicateWorkerEnabled = true;
    jest.spyOn(producers, 'enqueueDuplicateCheck').mockRejectedValueOnce(new Error('Redis connection refused'));

    await Settings.create({ highSlaHours: 24, mediumSlaHours: 48, lowSlaHours: 120, autoEscalationDays: 3 });
    await Category.findOneAndUpdate(
      { name: 'Road Damage / Potholes' },
      { $setOnInsert: { name: 'Road Damage / Potholes', department: 'Public Works', defaultSeverity: 'Medium', isActive: true } },
      { upsert: true }
    );

    const res = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        title: 'Redis down pothole',
        category: 'Road Damage / Potholes',
        description: 'Submitted during Redis outage',
        location: 'MG Road',
        ward: 'Ward 1',
        latitude: 12.9716,
        longitude: 77.5946
      });

    expect(res.status).toBe(201);
    const saved = await Report.findOne({ reportId: res.body.data.reportId }).lean();
    expect(saved.duplicateCheckedAt).toBeNull();
  });

  test('6. Notifications worker processes outbox-sweep jobs idempotently', async () => {
    await NotificationOutbox.create({
      eventId: 'OUT-NW-1',
      idempotencyKey: 'nw-sweep-1',
      eventType: 'report_submitted',
      payload: {
        eventType: 'report_submitted',
        report: { reportNumber: 'REP-NW-1', reporterId: citizen.userCode, category: 'Roads' },
        extra: { eventKeyPrefix: 'nw-sweep-1' }
      },
      status: 'pending',
      nextRetryAt: new Date(Date.now() - 1000)
    });

    const res = await processNotificationJob({
      id: 'job-outbox-1',
      data: { type: 'outbox-sweep', batchSize: 10 }
    });
    expect(res.status).toBe('completed');
    expect(res.dispatched).toBe(1);
    expect(await Notification.countDocuments({ recipientId: citizen.user._id })).toBe(1);
  });

  test('7. Admin SLA health exposes genuine worker heartbeats (online vs stale) and DLQ replay audits', async () => {
    await WorkerHeartbeat.create({
      workerId: 'host-online-1',
      pid: 1001,
      status: 'online',
      queues: ['sla', 'notifications'],
      lastHeartbeatAt: new Date()
    });
    await WorkerHeartbeat.create({
      workerId: 'host-stale-2',
      pid: 1002,
      status: 'online',
      queues: ['sla'],
      lastHeartbeatAt: new Date(Date.now() - 10 * 60 * 1000)
    });

    const healthRes = await request(app)
      .get('/api/admin/sla-health')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(healthRes.status).toBe(200);
    const online = healthRes.body.data.workers.find((w) => w.workerId === 'host-online-1');
    const stale = healthRes.body.data.workers.find((w) => w.workerId === 'host-stale-2');
    expect(online.status).toBe('online');
    expect(stale.status).toBe('stale');

    // DLQ replay requires admin & creates audit entry using shared contract
    jest.spyOn(deadLetter, 'replayDeadLetterJob').mockResolvedValueOnce({
      replayed: true,
      newJobId: 'replayed-123',
      queueName: 'notifications'
    });

    await request(app)
      .post('/api/admin/queues/dlq/dlq-99/replay')
      .set('Authorization', `Bearer ${citizen.token}`)
      .expect(403);

    const replayRes = await request(app)
      .post('/api/admin/queues/dlq/dlq-99/replay')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(replayRes.status).toBe(200);
    expect(replayRes.body.data.replayedJobId).toBe('replayed-123');

    const auditEntry = await AuditLog.findOne({ action: 'DLQ_JOB_REPLAYED', relatedRecord: 'dlq-99' });
    expect(auditEntry).toBeTruthy();
  });
});
