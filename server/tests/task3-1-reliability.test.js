/**
 * tests/task3-1-reliability.test.js
 *
 * Task 3.1 Reliability, Redis Recovery, SLA Lease Renewal & DLQ Hardening Suite:
 * - Note: Uses MongoMemoryReplSet + mocked BullMQ Queue/Job objects (no live Redis required).
 * 1. Duplicate-detection recovery after Redis outages & worker crashes
 * 2. Distributed SLA lease renewal, expiry, ownership loss abort, and shutdown stop
 * 3. DLQ replay contract, allowlist/schema validation, idempotency, RBAC, and audit safety
 */

const { app, request, createTestUser } = require('./helpers');
const env = require('../src/config/env');
const Category = require('../src/modules/categories/category.model');
const Settings = require('../src/modules/settings/settings.model');
const Report = require('../src/modules/reports/report.model');
const Ticket = require('../src/modules/tickets/ticket.model');
const AuditLog = require('../src/modules/audit/auditLog.model');
const {
  DistributedLock,
  acquireLease,
  renewLease,
  releaseLease
} = require('../src/modules/workers/distributedLock.model');
const { recoverPendingDuplicateChecks } = require('../src/modules/duplicates/duplicates.service');
const { processDuplicateDetectionJob } = require('../src/workers/duplicateDetectionWorker');
const {
  SLA_SCHEDULER_ID,
  processSlaJob,
  markSlaWorkerShuttingDown,
  resetSlaWorkerShutdownForTest
} = require('../src/workers/slaWorker');
const { runSlaSweep } = require('../src/modules/sla/sla.service');
const producers = require('../src/queues/producers');
const deadLetter = require('../src/queues/deadLetter');
const {
  deadLetterQueue,
  duplicateDetectionQueue,
  slaQueue,
  notificationsQueue
} = require('../src/queues/queueDefinitions');

describe('Task 3.1 Reliability, Redis Recovery, SLA Lease Renewal & DLQ Hardening', () => {
  let admin;
  let citizen;
  let authority;
  let origFlags;

  beforeEach(async () => {
    resetSlaWorkerShutdownForTest();
    origFlags = {
      slaMonitoringEnabled: env.slaMonitoringEnabled,
      duplicateDetectionEnabled: env.duplicateDetectionEnabled,
      duplicateWorkerEnabled: env.duplicateWorkerEnabled,
      outboxProcessorEnabled: env.outboxProcessorEnabled,
      emailNotificationsEnabled: env.emailNotificationsEnabled
    };

    env.slaMonitoringEnabled = false;
    env.duplicateDetectionEnabled = true;
    env.duplicateWorkerEnabled = true;
    env.outboxProcessorEnabled = false;
    env.emailNotificationsEnabled = false;

    await Promise.all([
      Report.init(),
      Ticket.init(),
      DistributedLock.init(),
      AuditLog.init()
    ]);

    admin = await createTestUser('admin');
    citizen = await createTestUser('citizen');
    authority = await createTestUser('authority');
  });

  afterEach(() => {
    Object.assign(env, origFlags);
    resetSlaWorkerShutdownForTest();
    jest.restoreAllMocks();
  });

  // ─── 1. Duplicate-detection recovery after Redis outages ───────────────────

  describe('1. Duplicate-detection Redis outage recovery', () => {
    const createReportDoc = (overrides = {}) =>
      Report.create({
        reportId: `REP-REC-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
        ticketNumber: `CR-REC-${Math.random().toString(36).slice(2, 8).toUpperCase()}`,
        title: 'Broken streetlight',
        category: 'Streetlights',
        description: 'Light out on main road',
        location: 'Main Road',
        wardNumber: 'Ward 1',
        status: 'Reported',
        geo: { type: 'Point', coordinates: [77.5946, 12.9716] },
        createdBy: citizen.userCode,
        ...overrides
      });

    test('Report created while Redis is down persists duplicateCheckedAt: null and recovers after Redis reconnects', async () => {
      await Settings.create({ highSlaHours: 24, mediumSlaHours: 48, lowSlaHours: 120, autoEscalationDays: 3 });
      await Category.create({ name: 'Streetlights', department: 'Electrical', defaultSeverity: 'Medium', isActive: true });

      jest.spyOn(producers, 'enqueueDuplicateCheck').mockRejectedValueOnce(new Error('ECONNREFUSED'));

      const res = await request(app)
        .post('/api/reports')
        .set('Authorization', `Bearer ${citizen.token}`)
        .send({
          title: 'Outage test streetlight',
          category: 'Streetlights',
          description: 'Created during Redis outage',
          location: '1st Cross',
          ward: 'Ward 1',
          latitude: 12.9716,
          longitude: 77.5946
        });

      expect(res.status).toBe(201);
      const reportId = res.body.data.reportId;

      const beforeRecovery = await Report.findOne({ reportId }).lean();
      expect(beforeRecovery.duplicateCheckedAt).toBeNull();

      // Redis is back: sweeper re-enqueues with stable jobId and does NOT mark duplicateCheckedAt yet
      const mockQueue = { getJob: jest.fn().mockResolvedValue(null) };
      const enqueuer = jest.fn().mockResolvedValue({ id: `dupcheck:${reportId}` });

      const recovery = await recoverPendingDuplicateChecks({
        graceMs: 0,
        enqueuer,
        queue: mockQueue
      });

      expect(recovery.status).toBe('completed');
      expect(recovery.enqueued).toBe(1);
      expect(enqueuer).toHaveBeenCalledWith(reportId, { jobId: `dupcheck:${reportId}` });

      const afterEnqueue = await Report.findOne({ reportId }).lean();
      expect(afterEnqueue.duplicateCheckedAt).toBeNull();

      // Only worker completion sets duplicateCheckedAt
      const workerRes = await processDuplicateDetectionJob({ id: `dupcheck:${reportId}`, data: { reportId } });
      expect(workerRes.status).toBe('completed');

      const afterWorker = await Report.findOne({ reportId }).lean();
      expect(afterWorker.duplicateCheckedAt).toBeTruthy();
    });

    test('Repeated sweeper execution skips active/waiting BullMQ jobs without creating duplicates', async () => {
      const rep = await createReportDoc({ reportId: 'REP-REC-ACTIVE' });

      const mockQueue = {
        getJob: jest.fn().mockResolvedValue({
          getState: jest.fn().mockResolvedValue('waiting'),
          remove: jest.fn()
        })
      };
      const enqueuer = jest.fn();

      const res = await recoverPendingDuplicateChecks({
        graceMs: 0,
        enqueuer,
        queue: mockQueue
      });

      expect(res.scanned).toBe(1);
      expect(res.skippedActive).toBe(1);
      expect(res.enqueued).toBe(0);
      expect(enqueuer).not.toHaveBeenCalled();

      const stillPending = await Report.findOne({ reportId: rep.reportId }).lean();
      expect(stillPending.duplicateCheckedAt).toBeNull();
    });

    test('Worker crash / stale failed job while duplicateCheckedAt is null removes stale job and re-enqueues', async () => {
      const rep = await createReportDoc({ reportId: 'REP-REC-CRASH' });
      const removeMock = jest.fn().mockResolvedValue(undefined);
      const mockQueue = {
        getJob: jest.fn().mockResolvedValue({
          getState: jest.fn().mockResolvedValue('failed'),
          remove: removeMock
        })
      };
      const enqueuer = jest.fn().mockResolvedValue({ id: `dupcheck:${rep.reportId}` });

      const res = await recoverPendingDuplicateChecks({
        graceMs: 0,
        enqueuer,
        queue: mockQueue
      });

      expect(removeMock).toHaveBeenCalledTimes(1);
      expect(enqueuer).toHaveBeenCalledWith(rep.reportId, { jobId: `dupcheck:${rep.reportId}` });
      expect(res.enqueued).toBe(1);
    });

    test('Ineligible reports (seed, canonicalized, terminal, rejected, missing geo) are excluded from recovery', async () => {
      await createReportDoc({ reportId: 'REP-INELIG-SEED', isSeed: true });
      await createReportDoc({ reportId: 'REP-INELIG-MERGED', canonicalReportId: 'REP-CANON-1', status: 'Duplicate' });
      await createReportDoc({ reportId: 'REP-INELIG-RESOLVED', status: 'Resolved' });
      await createReportDoc({ reportId: 'REP-INELIG-REJECTED', status: 'Rejected by Moderation' });
      await Report.create({
        reportId: 'REP-INELIG-NOGEO',
        ticketNumber: 'CR-NOGEO',
        title: 'No coordinates',
        category: 'Streetlights',
        description: 'Missing geo',
        wardNumber: 'Ward 1',
        status: 'Reported',
        createdBy: citizen.userCode
      });
      const eligible = await createReportDoc({ reportId: 'REP-ELIG-1' });

      const enqueuer = jest.fn().mockResolvedValue({ id: 'ok' });
      const mockQueue = { getJob: jest.fn().mockResolvedValue(null) };

      const res = await recoverPendingDuplicateChecks({ graceMs: 0, enqueuer, queue: mockQueue });
      expect(res.scanned).toBe(1);
      expect(res.enqueued).toBe(1);
      expect(enqueuer).toHaveBeenCalledWith(eligible.reportId, { jobId: `dupcheck:${eligible.reportId}` });
    });

    test('Disabled feature flags prevent recovery', async () => {
      await createReportDoc({ reportId: 'REP-FLAG-OFF' });
      env.duplicateWorkerEnabled = false;

      const enqueuer = jest.fn();
      const res = await recoverPendingDuplicateChecks({ graceMs: 0, enqueuer });
      expect(res.status).toBe('skipped');
      expect(res.reason).toBe('feature_flags_disabled');
      expect(enqueuer).not.toHaveBeenCalled();

      env.duplicateWorkerEnabled = true;
      env.duplicateDetectionEnabled = false;
      const res2 = await recoverPendingDuplicateChecks({ graceMs: 0, enqueuer });
      expect(res2.status).toBe('skipped');
      expect(enqueuer).not.toHaveBeenCalled();
    });

    test('Concurrent sweepers cannot claim the same recovery sweep simultaneously', async () => {
      await createReportDoc({ reportId: 'REP-CONC-1' });
      await acquireLease('duplicate-recovery-sweep', 'other-worker', 60000);

      const enqueuer = jest.fn();
      const res = await recoverPendingDuplicateChecks({
        graceMs: 0,
        holderId: 'this-worker',
        enqueuer
      });

      expect(res.status).toBe('skipped_lease_held');
      expect(enqueuer).not.toHaveBeenCalled();
    });
  });

  // ─── 2. Distributed SLA lease renewal & ownership safety ───────────────────

  describe('2. Distributed SLA lease renewal & ownership safety', () => {
    test('Normal lease acquisition, renewal, and release verify exact lockKey & holderId', async () => {
      const ok1 = await acquireLease(SLA_SCHEDULER_ID, 'holder-A', 10000);
      expect(ok1).toBe(true);

      // Different holder cannot renew or release
      const renewOther = await renewLease(SLA_SCHEDULER_ID, 'holder-B', 10000);
      expect(renewOther).toBe(false);

      const releaseOther = await releaseLease(SLA_SCHEDULER_ID, 'holder-B');
      expect(releaseOther).toBe(false);
      expect(await DistributedLock.findOne({ lockKey: SLA_SCHEDULER_ID })).toBeTruthy();

      // Owning holder can renew and extend expiresAt
      const before = await DistributedLock.findOne({ lockKey: SLA_SCHEDULER_ID }).lean();
      await new Promise((r) => setTimeout(r, 20));
      const renewOwn = await renewLease(SLA_SCHEDULER_ID, 'holder-A', 60000);
      expect(renewOwn).toBe(true);
      const after = await DistributedLock.findOne({ lockKey: SLA_SCHEDULER_ID }).lean();
      expect(new Date(after.expiresAt).getTime()).toBeGreaterThan(new Date(before.expiresAt).getTime());

      // Owning holder can release
      const released = await releaseLease(SLA_SCHEDULER_ID, 'holder-A');
      expect(released).toBe(true);
      expect(await DistributedLock.findOne({ lockKey: SLA_SCHEDULER_ID })).toBeNull();
    });

    test('Expired lease can be acquired by new worker; old holder cannot renew or release new holder lease', async () => {
      await DistributedLock.create({
        lockKey: SLA_SCHEDULER_ID,
        holderId: 'old-worker',
        acquiredAt: new Date(Date.now() - 120000),
        expiresAt: new Date(Date.now() - 5000)
      });

      // Expired lease cannot be renewed by old-worker
      expect(await renewLease(SLA_SCHEDULER_ID, 'old-worker', 60000)).toBe(false);

      // New worker acquires expired lease
      expect(await acquireLease(SLA_SCHEDULER_ID, 'new-worker', 60000)).toBe(true);

      // Old worker cannot release new worker's lease
      expect(await releaseLease(SLA_SCHEDULER_ID, 'old-worker')).toBe(false);
      const lock = await DistributedLock.findOne({ lockKey: SLA_SCHEDULER_ID }).lean();
      expect(lock.holderId).toBe('new-worker');
    });

    test('Long-running SLA sweep renews lease periodically and stops renewal after completion or failure', async () => {
      const clearSpy = jest.spyOn(global, 'clearInterval');
      let observedExpires = [];

      const res = await processSlaJob(
        { id: 'job-long', name: 'sla-sweep', data: { dryRun: true } },
        {
          holderId: 'long-holder',
          leaseTtlMs: 500,
          renewalIntervalMs: 30,
          runSlaSweep: async ({ shouldContinue }) => {
            expect(shouldContinue()).toBe(true);
            const l1 = await DistributedLock.findOne({ lockKey: SLA_SCHEDULER_ID }).lean();
            observedExpires.push(new Date(l1.expiresAt).getTime());
            await new Promise((r) => setTimeout(r, 90));
            expect(shouldContinue()).toBe(true);
            const l2 = await DistributedLock.findOne({ lockKey: SLA_SCHEDULER_ID }).lean();
            observedExpires.push(new Date(l2.expiresAt).getTime());
            return { runId: 'R1', mode: 'dry-run', ticketsScanned: 0 };
          }
        }
      );

      expect(res.runId).toBe('R1');
      expect(observedExpires[1]).toBeGreaterThan(observedExpires[0]);
      expect(clearSpy).toHaveBeenCalled();
      expect(await DistributedLock.findOne({ lockKey: SLA_SCHEDULER_ID })).toBeNull();

      // Failure also stops renewal and releases lease
      await expect(
        processSlaJob(
          { id: 'job-fail', name: 'sla-sweep', data: { dryRun: true } },
          {
            holderId: 'fail-holder',
            leaseTtlMs: 500,
            renewalIntervalMs: 30,
            runSlaSweep: async () => {
              throw new Error('Sweep boom');
            }
          }
        )
      ).rejects.toThrow('Sweep boom');
      expect(await DistributedLock.findOne({ lockKey: SLA_SCHEDULER_ID })).toBeNull();
    });

    test('Old worker aborts sweep mid-execution when lease ownership is lost or worker shuts down', async () => {
      await Settings.create({ highSlaHours: 24, mediumSlaHours: 48, lowSlaHours: 120, autoEscalationDays: 3 });

      // Seed two active tickets
      for (let i = 1; i <= 2; i += 1) {
        await Ticket.create({
          ticketNumber: `CR-ABORT-${i}`,
          reportIds: [`REP-ABORT-${i}`],
          category: 'Roads',
          subject: `Ticket ${i}`,
          currentStatus: 'Reported',
          urgencyLevel: 'High',
          slaWindowStartAt: new Date(Date.now() - 30 * 3600 * 1000),
          expectedResolutionDate: new Date(Date.now() - 6 * 3600 * 1000)
        });
      }

      // 1. Direct runSlaSweep abort on shouldContinue() === false
      let calls = 0;
      const sweepRes = await runSlaSweep({
        dryRun: true,
        batchSize: 1,
        shouldContinue: () => {
          calls += 1;
          return calls <= 2; // allow first ticket, abort before second
        }
      });
      expect(sweepRes.abortedLeaseLost).toBe(true);
      expect(sweepRes.ticketsScanned).toBe(1);

      // 2. Live processSlaJob detects external lock takeover on renewal tick
      let continueDuringSweep = true;
      await processSlaJob(
        { id: 'job-takeover', name: 'sla-sweep', data: { dryRun: true } },
        {
          holderId: 'victim-worker',
          leaseTtlMs: 5000,
          renewalIntervalMs: 25,
          runSlaSweep: async ({ shouldContinue }) => {
            // Simulate another worker stealing/holding the lock in DB
            await DistributedLock.updateOne(
              { lockKey: SLA_SCHEDULER_ID },
              { $set: { holderId: 'thief-worker' } }
            );
            await new Promise((r) => setTimeout(r, 70));
            continueDuringSweep = shouldContinue();
            return { runId: 'R-ABORT', mode: 'dry-run', ticketsScanned: 0, abortedLeaseLost: !continueDuringSweep };
          }
        }
      );
      expect(continueDuringSweep).toBe(false);

      // 3. Shutdown prevents new sweep start
      markSlaWorkerShuttingDown();
      const shutRes = await processSlaJob({ id: 'job-shut', name: 'sla-sweep' });
      expect(shutRes.status).toBe('skipped_shutting_down');
    });
  });

  // ─── 3. DLQ replay contract & security ─────────────────────────────────────

  describe('3. DLQ replay contract, validation, idempotency & audit safety', () => {
    const makeDlqJob = (overrides = {}) => ({
      id: 'dlq:notifications:1',
      data: {
        originalQueue: 'notifications',
        originalJobName: 'send-notification',
        originalJobId: 'notif-1',
        data: { type: 'email', userId: 'USR-1', reportId: 'REP-1' },
        ...overrides
      },
      updateData: jest.fn().mockResolvedValue(undefined),
      remove: jest.fn().mockResolvedValue(undefined)
    });

    test('Successful replay returns { replayed: true, newJobId, queueName } and records audit log', async () => {
      const dlqJob = makeDlqJob();
      jest.spyOn(deadLetterQueue, 'getJob').mockResolvedValueOnce(dlqJob);
      jest.spyOn(notificationsQueue, 'getJob').mockResolvedValueOnce(null);
      jest.spyOn(notificationsQueue, 'add').mockResolvedValueOnce({ id: 'dlq-replay:dlq:notifications:1' });

      const res = await request(app)
        .post('/api/admin/queues/dlq/dlq:notifications:1/replay')
        .set('Authorization', `Bearer ${admin.token}`);

      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({
        dlqJobId: 'dlq:notifications:1',
        replayed: true,
        replayedJobId: 'dlq-replay:dlq:notifications:1',
        queueName: 'notifications'
      });

      const audit = await AuditLog.findOne({ action: 'DLQ_JOB_REPLAYED', relatedRecord: 'dlq:notifications:1' });
      expect(audit).toBeTruthy();
      expect(audit.description).toContain('notifications');
      expect(audit.description).toContain('dlq-replay:dlq:notifications:1');
    });

    test('Unknown DLQ job returns 404 and creates NO audit entry', async () => {
      jest.spyOn(deadLetterQueue, 'getJob').mockResolvedValueOnce(null);

      const res = await request(app)
        .post('/api/admin/queues/dlq/dlq-missing/replay')
        .set('Authorization', `Bearer ${admin.token}`);

      expect(res.status).toBe(404);
      expect(await AuditLog.countDocuments({ action: 'DLQ_JOB_REPLAYED' })).toBe(0);
    });

    test('Unsupported queue (including removed classification) is rejected with 400 and no audit entry', async () => {
      jest.spyOn(deadLetterQueue, 'getJob').mockResolvedValueOnce(
        makeDlqJob({ originalQueue: 'classification', originalJobName: 'classify-report' })
      );

      const res = await request(app)
        .post('/api/admin/queues/dlq/dlq-bad-q/replay')
        .set('Authorization', `Bearer ${admin.token}`);

      expect(res.status).toBe(400);
      expect(await AuditLog.countDocuments({ action: 'DLQ_JOB_REPLAYED' })).toBe(0);
    });

    test('Unsupported job name is rejected with 400 and no audit entry', async () => {
      jest.spyOn(deadLetterQueue, 'getJob').mockResolvedValueOnce(
        makeDlqJob({ originalQueue: 'sla', originalJobName: 'evil-drop-db' })
      );

      const res = await request(app)
        .post('/api/admin/queues/dlq/dlq-bad-name/replay')
        .set('Authorization', `Bearer ${admin.token}`);

      expect(res.status).toBe(400);
      expect(await AuditLog.countDocuments({ action: 'DLQ_JOB_REPLAYED' })).toBe(0);
    });

    test('Invalid payload schema is rejected with 400 and no audit entry', async () => {
      jest.spyOn(deadLetterQueue, 'getJob').mockResolvedValueOnce(
        makeDlqJob({
          originalQueue: 'duplicate-detection',
          originalJobName: 'check-duplicate',
          data: { reportId: '' }
        })
      );

      const res = await request(app)
        .post('/api/admin/queues/dlq/dlq-bad-payload/replay')
        .set('Authorization', `Bearer ${admin.token}`);

      expect(res.status).toBe(400);
      expect(await AuditLog.countDocuments({ action: 'DLQ_JOB_REPLAYED' })).toBe(0);
    });

    test('Duplicate replay (already replayedAt or existing idempotent replay job) is rejected with 409', async () => {
      jest.spyOn(deadLetterQueue, 'getJob').mockResolvedValueOnce(
        makeDlqJob({ replayedAt: new Date().toISOString() })
      );

      const res1 = await request(app)
        .post('/api/admin/queues/dlq/dlq-dup-1/replay')
        .set('Authorization', `Bearer ${admin.token}`);
      expect(res1.status).toBe(409);

      jest.spyOn(deadLetterQueue, 'getJob').mockResolvedValueOnce(makeDlqJob());
      jest.spyOn(notificationsQueue, 'getJob').mockResolvedValueOnce({ id: 'dlq-replay:dlq-dup-2' });

      const res2 = await request(app)
        .post('/api/admin/queues/dlq/dlq-dup-2/replay')
        .set('Authorization', `Bearer ${admin.token}`);
      expect(res2.status).toBe(409);
      expect(await AuditLog.countDocuments({ action: 'DLQ_JOB_REPLAYED' })).toBe(0);
    });

    test('Admin RBAC enforced for DLQ replay (citizen and authority receive 403)', async () => {
      await request(app)
        .post('/api/admin/queues/dlq/dlq-rbac/replay')
        .set('Authorization', `Bearer ${citizen.token}`)
        .expect(403);

      await request(app)
        .post('/api/admin/queues/dlq/dlq-rbac/replay')
        .set('Authorization', `Bearer ${authority.token}`)
        .expect(403);
    });

    test('Replay failure when targetQueue.add throws does not falsely report success or create audit entry', async () => {
      const dlqJob = makeDlqJob({
        originalQueue: 'duplicate-detection',
        originalJobName: 'check-duplicate',
        data: { reportId: 'REP-55' }
      });
      jest.spyOn(deadLetterQueue, 'getJob').mockResolvedValueOnce(dlqJob);
      jest.spyOn(duplicateDetectionQueue, 'getJob').mockResolvedValueOnce(null);
      jest.spyOn(duplicateDetectionQueue, 'add').mockRejectedValueOnce(new Error('Redis write error'));

      const res = await request(app)
        .post('/api/admin/queues/dlq/dlq-fail-add/replay')
        .set('Authorization', `Bearer ${admin.token}`);

      expect(res.status).toBe(500);
      expect(dlqJob.remove).not.toHaveBeenCalled();
      expect(await AuditLog.countDocuments({ action: 'DLQ_JOB_REPLAYED' })).toBe(0);
    });

    test('Failure removing DLQ entry after targetQueue.add succeeds still reports replayed: true and keeps deterministic jobId', async () => {
      const dlqJob = makeDlqJob({
        originalQueue: 'sla',
        originalJobName: 'sla-sweep',
        data: { dryRun: true }
      });
      dlqJob.remove.mockRejectedValueOnce(new Error('Redis transient error on remove'));

      jest.spyOn(deadLetterQueue, 'getJob').mockResolvedValueOnce(dlqJob);
      jest.spyOn(slaQueue, 'getJob').mockResolvedValueOnce(null);
      jest.spyOn(slaQueue, 'add').mockResolvedValueOnce({ id: 'dlq-replay:dlq-rm-fail' });

      const result = await deadLetter.replayDeadLetterJob('dlq-rm-fail');
      expect(result).toEqual({
        replayed: true,
        newJobId: 'dlq-replay:dlq-rm-fail',
        queueName: 'sla'
      });
      expect(slaQueue.add).toHaveBeenCalledWith(
        'sla-sweep',
        { dryRun: true },
        { jobId: 'dlq-replay:dlq-rm-fail' }
      );
    });
  });
});
