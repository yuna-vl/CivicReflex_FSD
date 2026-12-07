/**
 * tests/audit-chain-concurrency.test.js
 *
 * Verifies multi-process / concurrent transactional audit-chain protection:
 * 1. Simultaneous initial AuditChainHead bootstrap + concurrent writes produce an intact chain.
 * 2. High-concurrency API + worker simulated writes serialize cleanly via MongoDB transactions.
 * 3. Pre-existing AuditLog history is preserved and AuditChainHead bootstraps from its tip.
 * 4. Conditional AuditChainHead prevHash mismatch aborts transaction and rolls back Counter & AuditLog.
 * 5. Transactional failure fails closed (never falls back to an in-process queue).
 */

const mongoose = require('mongoose');
const AuditLog = require('../src/modules/audit/auditLog.model');
const AuditChainHead = require('../src/modules/audit/auditChainHead.model');
const { HEAD_DOC_ID } = require('../src/modules/audit/auditChainHead.model');
const { Counter } = require('../src/utils/counter');
const {
  app,
  request,
  createTestUser
} = require('./helpers');
const Department = require('../src/modules/departments/department.model');
const {
  logAudit,
  requireAudit,
  _writeAuditEntry,
  verifyChain
} = require('../src/modules/audit/audit.service');

describe('Transactional Audit-Chain Concurrency Protection', () => {
  it('handles simultaneous bootstrap and concurrent API + worker writes without forking the chain', async () => {
    // Fire 12 concurrent audit writes simultaneously (simulating API + worker processes)
    const writes = Array.from({ length: 12 }, (_, idx) =>
      logAudit({
        action: idx % 2 === 0 ? 'SLA_BREACHED' : 'TICKET_ASSIGNED',
        relatedRecord: `CR-2026-${9001 + idx}`,
        user: idx % 2 === 0 ? 'System (SLA Monitor)' : 'Authority (USR-2001)',
        role: idx % 2 === 0 ? 'system' : 'authority',
        description: `Concurrent audit write #${idx + 1}`
      })
    );

    const results = await Promise.all(writes);
    expect(results.every((r) => r !== null)).toBe(true);

    const count = await AuditLog.countDocuments();
    expect(count).toBe(12);

    const verification = await verifyChain();
    expect(verification.status).toBe('intact');
    expect(verification.count).toBe(12);

    const head = await AuditChainHead.findById(HEAD_DOC_ID);
    expect(head).not.toBeNull();

    const counter = await Counter.findOne({ name: 'audit' });
    expect(counter.seq).toBe(1012);
  });

  it('bootstraps AuditChainHead from pre-existing AuditLog history and continues the chain intact', async () => {
    // Seed 2 existing valid blocks without an AuditChainHead document
    const first = await _writeAuditEntry({
      action: 'INITIAL_EVENT',
      relatedRecord: 'REP-1',
      user: 'Admin (ADM-1)',
      role: 'admin',
      description: 'Pre-existing block 1'
    });
    expect(first).not.toBeNull();

    // Remove AuditChainHead to simulate upgrading an existing database
    await AuditChainHead.deleteMany({});

    const second = await _writeAuditEntry({
      action: 'POST_UPGRADE_EVENT',
      relatedRecord: 'REP-2',
      user: 'System (SLA Monitor)',
      role: 'system',
      description: 'Post-bootstrap block 2'
    });

    expect(second.prevHash).toBe(first.hash);
    const verification = await verifyChain();
    expect(verification.status).toBe('intact');
    expect(verification.count).toBe(2);
  });

  it('aborts transaction and rolls back AuditLog and Counter if AuditChainHead condition fails', async () => {
    // Establish initial head
    await _writeAuditEntry({
      action: 'SEED_HEAD',
      relatedRecord: 'CR-1',
      user: 'Admin (ADM-1)',
      role: 'admin',
      description: 'Initial head'
    });

    const beforeCounter = await Counter.findOne({ name: 'audit' });
    const beforeCount = await AuditLog.countDocuments();

    // Tamper AuditChainHead headHash mid-transaction via spy on updateOne to simulate mismatch
    const origUpdateOne = AuditChainHead.updateOne.bind(AuditChainHead);
    const spy = jest.spyOn(AuditChainHead, 'updateOne').mockResolvedValue({ matchedCount: 0, modifiedCount: 0 });

    await expect(
      _writeAuditEntry({
        action: 'SHOULD_ABORT',
        relatedRecord: 'CR-2',
        user: 'System (SLA Monitor)',
        role: 'system',
        description: 'Must abort and roll back'
      })
    ).rejects.toThrow(/conditional update failed/i);

    spy.mockRestore();
    void origUpdateOne;

    // Verify zero partial AuditLog entries and Counter was rolled back
    expect(await AuditLog.countDocuments()).toBe(beforeCount);
    const afterCounter = await Counter.findOne({ name: 'audit' });
    expect(afterCounter.seq).toBe(beforeCounter.seq);
    expect((await verifyChain()).status).toBe('intact');
  });

  it('fails closed without falling back to an in-process queue when session creation fails', async () => {
    const startSessionSpy = jest
      .spyOn(mongoose, 'startSession')
      .mockRejectedValueOnce(new Error('Transactions unsupported'));

    const res = await logAudit({
      action: 'FAIL_CLOSED_TEST',
      relatedRecord: 'CR-999',
      user: 'System (SLA Monitor)',
      role: 'system',
      description: 'Should fail closed'
    });

    expect(res).toBeNull();
    expect(await AuditLog.countDocuments()).toBe(0);
    startSessionSpy.mockRestore();
  });

  it('controlled staging bootstrap: bootstraps from pre-existing AUD-2026-1036 & Counter=1036 under concurrent appends without touching historical records', async () => {
    const crypto = require('crypto');
    const calcHash = (prev, id, ts, action, rec, user, role, desc) =>
      crypto.createHash('sha256').update([prev, id, ts.toISOString(), action, rec, user, role, desc].join('|')).digest('hex');

    const ts1 = new Date('2026-12-04T14:24:46.004Z');
    const prev1 = 'a'.repeat(64);
    const hash1 = calcHash(prev1, 'AUD-2026-1035', ts1, 'LOGIN_SUCCESS', 'ADM-SYS-001', 'Admin (ADM-SYS-001)', 'admin', 'Historical 1035');

    const ts2 = new Date('2026-12-05T02:50:37.866Z');
    const hash2 = calcHash(hash1, 'AUD-2026-1036', ts2, 'DIRECTORATE_IMPORT_APPLIED', 'DIR-IMP-TEST', 'CLI Importer (SYS-IMPORT)', 'admin', 'Historical 1036');

    await AuditLog.insertMany([
      { auditId: 'AUD-2026-1035', timestamp: ts1, action: 'LOGIN_SUCCESS', relatedRecord: 'ADM-SYS-001', user: 'Admin (ADM-SYS-001)', role: 'admin', description: 'Historical 1035', prevHash: prev1, hash: hash1 },
      { auditId: 'AUD-2026-1036', timestamp: ts2, action: 'DIRECTORATE_IMPORT_APPLIED', relatedRecord: 'DIR-IMP-TEST', user: 'CLI Importer (SYS-IMPORT)', role: 'admin', description: 'Historical 1036', prevHash: hash1, hash: hash2 }
    ]);
    await Counter.create({ name: 'audit', seq: 1036 });
    expect(await AuditChainHead.countDocuments()).toBe(0);

    // Concurrent first writes from API + worker
    const [r1, r2, r3] = await Promise.all([
      requireAudit({ action: 'SLA_SWEEP', relatedRecord: 'CR-1', user: 'System (SLA Monitor)', role: 'system', description: 'Sweep 1' }),
      requireAudit({ action: 'SLA_BREACHED', relatedRecord: 'CR-2', user: 'System (SLA Monitor)', role: 'system', description: 'Breach 2' }),
      requireAudit({ action: 'USER_SUSPENDED', relatedRecord: 'USR-9', user: 'Admin (ADM-1)', role: 'admin', description: 'Suspend 9' })
    ]);

    expect([r1, r2, r3].every(Boolean)).toBe(true);
    // Only 1 singleton AuditChainHead created
    expect(await AuditChainHead.countDocuments()).toBe(1);
    const head = await AuditChainHead.findById(HEAD_DOC_ID);
    const counter = await Counter.findOne({ name: 'audit' });
    expect(counter.seq).toBe(1039);

    // Historical records untouched
    const hist1035 = await AuditLog.findOne({ auditId: 'AUD-2026-1035' });
    const hist1036 = await AuditLog.findOne({ auditId: 'AUD-2026-1036' });
    expect(hist1035.hash).toBe(hash1);
    expect(hist1036.hash).toBe(hash2);

    // Every new record chains cleanly from hash2 -> head.headHash
    const newLogs = await AuditLog.find({ auditId: { $in: [r1.auditId, r2.auditId, r3.auditId] } }).sort({ timestamp: 1 }).lean();
    expect(newLogs[0].prevHash).toBe(hash2);
    expect(newLogs[1].prevHash).toBe(newLogs[0].hash);
    expect(newLogs[2].prevHash).toBe(newLogs[1].hash);
    expect(head.headHash).toBe(newLogs[2].hash);
  });

  it('security-sensitive admin operations fail (never return 200) when requireAudit cannot commit', async () => {
    const admin = await createTestUser('admin');
    await Department.create({ name: 'Test Dept', code: 'AUDIT-FAIL', isActive: true });

    const startSessionSpy = jest
      .spyOn(mongoose, 'startSession')
      .mockRejectedValueOnce(new Error('Audit transaction unavailable'));

    const res = await request(app)
      .patch('/api/admin/departments/AUDIT-FAIL')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ verificationStatus: 'verified' });

    expect(res.status).toBe(500);
    startSessionSpy.mockRestore();
  });
});
