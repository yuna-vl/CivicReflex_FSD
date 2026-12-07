/**
 * tests/department-verification-masking.test.js
 *
 * Regression tests for P0 Department Verification & Contact Masking:
 * 1-5. Strict positive verification rule (verified exposes; demo_unverified,
 *      awaiting_verification, published_unreverified, and missing verificationStatus mask).
 * 6. Budget is masked unless verified.
 * 7. Genuine operational metrics (engineers, activeCases, slaComplianceRate) still compute.
 * 8. Non-admin users cannot change verificationStatus (401/403).
 * 9-12. Backfill script dry-run (0 writes), apply (updates only verificationStatus on 5 targets),
 *       refusal to downgrade verified records, and idempotency.
 */

const { app, request, createTestUser } = require('./helpers');
const Department = require('../src/modules/departments/department.model');
const User = require('../src/modules/users/user.model');
const Report = require('../src/modules/reports/report.model');
const AuditLog = require('../src/modules/audit/auditLog.model');
const {
  TARGET_CODES,
  runDepartmentBackfill
} = require('../src/scripts/backfillDepartmentVerification');

describe('Department Verification & Contact Masking Regression Suite', () => {
  let admin;
  let citizen;
  let authority;

  beforeEach(async () => {
    admin = await createTestUser('admin');
    citizen = await createTestUser('citizen');
    authority = await createTestUser('authority');
  });

  it('exposes nodalOfficer, contactEmail, and budget ONLY when verificationStatus === "verified"', async () => {
    await Department.create([
      {
        name: 'Verified Dept',
        code: 'VER-DEPT',
        nodalOfficer: 'Verified Nodal Head',
        contactEmail: 'verified@bbmp.gov.in',
        budgetAllocation: { amount: '₹5.00 Cr', financialYear: '2025-26' },
        verificationStatus: 'verified',
        isSeed: false,
        isActive: true
      },
      {
        name: 'Demo Unverified Dept',
        code: 'DEMO-DEPT',
        nodalOfficer: 'Fake Demo Officer',
        contactEmail: 'demo@civicreflex.gov.in',
        budgetAllocation: { amount: '₹4.50 Cr', financialYear: '2025-26' },
        verificationStatus: 'demo_unverified',
        isSeed: false,
        isActive: true
      },
      {
        name: 'Awaiting Verification Dept',
        code: 'AWAIT-DEPT',
        nodalOfficer: 'Unverified Officer',
        contactEmail: 'await@civicreflex.gov.in',
        budgetAllocation: { amount: '₹2.00 Cr', financialYear: '2025-26' },
        verificationStatus: 'awaiting_verification',
        isSeed: false,
        isActive: true
      },
      {
        name: 'Published Unreverified Dept',
        code: 'PUB-DEPT',
        nodalOfficer: 'Snapshot Officer',
        contactEmail: 'pub@bbmp.gov.in',
        budgetAllocation: { amount: '₹1.00 Cr', financialYear: '2025-26' },
        verificationStatus: 'published_unreverified',
        isSeed: false,
        isActive: true
      }
    ]);

    // Insert a document with missing verificationStatus directly via collection
    await Department.collection.insertOne({
      name: 'Missing Status Dept',
      code: 'MISS-DEPT',
      nodalOfficer: 'Legacy Demo Officer',
      contactEmail: 'legacy@civicreflex.gov.in',
      budgetAllocated: '₹3.00 Cr',
      isSeed: false,
      isActive: true
    });

    const res = await request(app).get('/api/departments').expect(200);
    const byCode = new Map(res.body.data.map((d) => [d.code, d]));

    // 1. Verified exposes approved fields
    expect(byCode.get('VER-DEPT').nodalOfficer).toBe('Verified Nodal Head');
    expect(byCode.get('VER-DEPT').contactEmail).toBe('verified@bbmp.gov.in');
    expect(byCode.get('VER-DEPT').budgetAllocated).toBe('₹5.00 Cr');

    // 2-6. All non-verified states mask nodalOfficer, contactEmail, and budgetAllocated
    for (const code of ['DEMO-DEPT', 'AWAIT-DEPT', 'PUB-DEPT', 'MISS-DEPT']) {
      const d = byCode.get(code);
      expect(d.nodalOfficer).toBeNull();
      expect(d.contactEmail).toBeNull();
      expect(d.budgetAllocated).toBeNull();
      expect(d.budgetAllocation).toBeNull();
    }

    // Verify GET /api/departments/:code enforces the same masking
    const singleMiss = await request(app).get('/api/departments/MISS-DEPT').expect(200);
    expect(singleMiss.body.data.nodalOfficer).toBeNull();
    expect(singleMiss.body.data.contactEmail).toBeNull();
    expect(singleMiss.body.data.budgetAllocated).toBeNull();
  });

  it('continues computing genuine operational metrics for unverified departments', async () => {
    await Department.create({
      name: 'Solid Waste Management',
      code: 'SWM-METRIC',
      nodalOfficer: 'Fake Officer',
      contactEmail: 'fake@civicreflex.gov.in',
      verificationStatus: 'demo_unverified',
      isActive: true
    });

    await User.create({
      userCode: 'USR-ENG-SWM',
      name: 'Real Field Engineer',
      email: 'real.eng@test.local',
      passwordHash: 'hash',
      role: 'field_officer',
      department: 'Solid Waste Management',
      accountStatus: 'Active'
    });

    await Report.create({
      reportId: 'REP-SWM-1',
      title: 'Waste pile',
      category: 'Garbage and Waste Management',
      description: 'Real report',
      status: 'In Progress',
      assignedDepartment: 'Solid Waste Management',
      slaTargetDate: new Date(Date.now() + 24 * 3600 * 1000)
    });

    const res = await request(app).get('/api/departments/SWM-METRIC').expect(200);
    expect(res.body.data.engineersCount).toBe(1);
    expect(res.body.data.activeCases).toBe(1);
    expect(res.body.data.slaComplianceRate).toBe(100);
    // Contact remains masked
    expect(res.body.data.nodalOfficer).toBeNull();
    expect(res.body.data.contactEmail).toBeNull();
  });

  it('blocks non-admin users from changing department verificationStatus and audits admin changes', async () => {
    await Department.create({
      name: 'Roads and Infrastructure',
      code: 'PWD-RBAC',
      verificationStatus: 'demo_unverified',
      isActive: true
    });

    await request(app)
      .patch('/api/admin/departments/PWD-RBAC')
      .send({ verificationStatus: 'verified' })
      .expect(401);

    await request(app)
      .patch('/api/admin/departments/PWD-RBAC')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({ verificationStatus: 'verified' })
      .expect(403);

    await request(app)
      .patch('/api/admin/departments/PWD-RBAC')
      .set('Authorization', `Bearer ${authority.token}`)
      .send({ verificationStatus: 'verified' })
      .expect(403);

    const okRes = await request(app)
      .patch('/api/admin/departments/PWD-RBAC')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ verificationStatus: 'verified' })
      .expect(200);

    expect(okRes.body.data.verificationStatus).toBe('verified');
    await new Promise((resolve) => setTimeout(resolve, 100));
    const audit = await AuditLog.findOne({ action: 'DEPARTMENT_UPDATED', relatedRecord: 'PWD-RBAC' });
    expect(audit).not.toBeNull();
  });

  describe('Safe Department Backfill Script', () => {
    const seedFiveLegacyDepts = async () => {
      await Department.collection.insertMany(
        TARGET_CODES.map((code) => ({
          name: `Legacy ${code}`,
          code,
          nodalOfficer: `Demo Officer ${code}`,
          contactEmail: `${code.toLowerCase()}@civicreflex.gov.in`,
          budgetAllocated: '₹1.00 Cr',
          isSeed: false,
          isActive: true
        }))
      );
    };

    it('dry-run performs zero writes on the 5 target departments', async () => {
      await seedFiveLegacyDepts();

      const dry = await runDepartmentBackfill({ mode: 'dry-run' });
      expect(dry.mode).toBe('dry-run');
      expect(dry.targetedCount).toBe(5);
      expect(dry.updatedCount).toBe(5);

      const docsAfter = await Department.collection.find({ code: { $in: TARGET_CODES } }).toArray();
      expect(docsAfter.every((d) => d.verificationStatus === undefined)).toBe(true);
    });

    it('apply updates ONLY verificationStatus to demo_unverified and is idempotent', async () => {
      await seedFiveLegacyDepts();
      const beforeDocs = await Department.collection
        .find({ code: { $in: TARGET_CODES } })
        .sort({ code: 1 })
        .toArray();

      const first = await runDepartmentBackfill({ mode: 'apply' });
      expect(first.mode).toBe('apply');
      expect(first.targetedCount).toBe(5);
      expect(first.updatedCount).toBe(5);
      expect(first.unchangedCount).toBe(0);

      const afterDocs = await Department.collection
        .find({ code: { $in: TARGET_CODES } })
        .sort({ code: 1 })
        .toArray();

      afterDocs.forEach((doc, idx) => {
        expect(String(doc._id)).toBe(String(beforeDocs[idx]._id));
        expect(doc.code).toBe(beforeDocs[idx].code);
        expect(doc.name).toBe(beforeDocs[idx].name);
        expect(doc.isSeed).toBe(false);
        expect(doc.verificationStatus).toBe('demo_unverified');
      });

      // Re-run: idempotent (0 updated, 5 unchanged)
      const second = await runDepartmentBackfill({ mode: 'apply' });
      expect(second.updatedCount).toBe(0);
      expect(second.unchangedCount).toBe(5);
    });

    it('refuses to downgrade any target department already marked verified', async () => {
      await seedFiveLegacyDepts();
      await Department.updateOne({ code: 'PWD-ROADS' }, { $set: { verificationStatus: 'verified' } });

      await expect(runDepartmentBackfill({ mode: 'apply' })).rejects.toThrow(/already verified/i);

      const pwd = await Department.findOne({ code: 'PWD-ROADS' });
      expect(pwd.verificationStatus).toBe('verified');
    });
  });
});
