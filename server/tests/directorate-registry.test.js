/**
 * tests/directorate-registry.test.js
 *
 * Integration tests for the Real Municipal Directorate Registry:
 * - Official GBA & Five City Corporations CSV import (dry-run, apply, idempotency, conflict preservation)
 * - Manually verified record protection
 * - RBAC enforcement on admin-only directorate & department routes
 * - Dynamic operational metrics (engineers, active cases, SLA compliance, missing budget)
 * - Safe department deactivation preserving existing Report references
 * - Search, filtering, officer detail, and audit logging
 */

const { app, request, createTestUser } = require('./helpers');
const Department = require('../src/modules/departments/department.model');
const GovernmentOfficer = require('../src/modules/departments/governmentOfficer.model');
const OfficerAssignment = require('../src/modules/departments/officerAssignment.model');
const DirectorateImportLog = require('../src/modules/departments/directorateImportLog.model');
const User = require('../src/modules/users/user.model');
const Report = require('../src/modules/reports/report.model');
const AuditLog = require('../src/modules/audit/auditLog.model');
const { runDirectorateImport } = require('../src/modules/departments/directorateImporter');

describe('Municipal Directorate Registry Integration Suite', () => {
  let admin;
  let citizen;
  let authority;
  let fieldOfficer;

  beforeEach(async () => {
    admin = await createTestUser('admin');
    citizen = await createTestUser('citizen');
    authority = await createTestUser('authority');
    fieldOfficer = await createTestUser('field_officer');
  });

  describe('Official GBA & City Corporations CSV Importer', () => {
    it('runs dry-run without writing to the database and accounts for all 88 source rows', async () => {
      const result = await runDirectorateImport({ mode: 'dry-run', executedBy: 'Jest Test' });

      expect(result.mode).toBe('dry-run');
      expect(result.asOfDate).toBe('2025-12-08');
      expect(result.summary.totalSourceRows).toBe(88);
      expect(result.summary.gbaRows).toBe(33);
      expect(result.summary.corporationRows).toBe(55);
      expect(result.summary.officersCreated).toBe(85);
      expect(result.summary.assignmentsCreated).toBe(88);
      expect(result.summary.conflictsCount).toBeGreaterThanOrEqual(5);

      expect(await GovernmentOfficer.countDocuments()).toBe(0);
      expect(await OfficerAssignment.countDocuments()).toBe(0);
      expect(await DirectorateImportLog.countDocuments()).toBe(0);
    });

    it('applies import idempotently, preserves exact source strings, flags irregularities, and infers zero department links', async () => {
      const first = await runDirectorateImport({ mode: 'apply', executedBy: 'Jest Test' });
      expect(first.summary.officersCreated).toBe(85);
      expect(first.summary.assignmentsCreated).toBe(88);

      expect(await GovernmentOfficer.countDocuments()).toBe(85);
      expect(await OfficerAssignment.countDocuments()).toBe(88);
      expect(await OfficerAssignment.countDocuments({ departmentId: { $ne: null } })).toBe(0);

      // Verify exact preservation of irregular source entries
      const southCommissioner = await GovernmentOfficer.findOne({
        emailAsPublished: 'comm.south.bga@gmail.comm'
      });
      expect(southCommissioner).not.toBeNull();
      expect(southCommissioner.dataQualityFlags).toContain('invalid_email_syntax');

      const westAddlComm = await GovernmentOfficer.findOne({
        phoneAsPublished: '9945 42835'
      });
      expect(westAddlComm).not.toBeNull();
      expect(westAddlComm.dataQualityFlags).toContain('non_10_digit_phone');

      // Verify shared phone records remain separate (not merged by phone or name alone)
      const sharedPhoneOfficers = await GovernmentOfficer.find({
        phoneNormalizedDigits: '9480684268'
      });
      expect(sharedPhoneOfficers).toHaveLength(2);
      expect(sharedPhoneOfficers.every((o) => o.verificationState === 'conflict_flagged')).toBe(true);

      // Re-run import: must be idempotent (0 new officers or assignments)
      const second = await runDirectorateImport({ mode: 'apply', executedBy: 'Jest Test' });
      expect(second.summary.officersCreated).toBe(0);
      expect(second.summary.assignmentsCreated).toBe(0);
      expect(await GovernmentOfficer.countDocuments()).toBe(85);
      expect(await OfficerAssignment.countDocuments()).toBe(88);
    });

    it('does not overwrite manuallyVerified officer records on re-import', async () => {
      await runDirectorateImport({ mode: 'apply', executedBy: 'Jest Test' });
      const target = await GovernmentOfficer.findOne({ administrativeLevel: 'GBA Head Office' });
      target.nameAsPublished = 'Verified Custom Correction';
      target.manuallyVerified = true;
      await target.save();

      await runDirectorateImport({ mode: 'apply', executedBy: 'Jest Test' });
      const reloaded = await GovernmentOfficer.findById(target._id);
      expect(reloaded.nameAsPublished).toBe('Verified Custom Correction');
    });
  });

  describe('RBAC & Administrative Directorate Endpoints', () => {
    it('blocks non-admin roles from accessing directorate management endpoints', async () => {
      await request(app).get('/api/admin/directorate/officers').expect(401);
      await request(app)
        .get('/api/admin/directorate/officers')
        .set('Authorization', `Bearer ${citizen.token}`)
        .expect(403);
      await request(app)
        .get('/api/admin/directorate/officers')
        .set('Authorization', `Bearer ${fieldOfficer.token}`)
        .expect(403);
      await request(app)
        .get('/api/admin/directorate/officers')
        .set('Authorization', `Bearer ${authority.token}`)
        .expect(403);
    });

    it('supports filtering by administrativeLevel, corporation, zone, conflict, search, detail view, and verification with audit log', async () => {
      await runDirectorateImport({ mode: 'apply', executedBy: 'Jest Test' });

      const gbaRes = await request(app)
        .get('/api/admin/directorate/officers?administrativeLevel=GBA+Head+Office&limit=50')
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);
      expect(gbaRes.body.data.total).toBe(33);

      const zoneRes = await request(app)
        .get('/api/admin/directorate/officers?corporation=Bengaluru+Central+City+Corporation&zone=Zone+01')
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);
      expect(zoneRes.body.data.total).toBe(3);

      const searchRes = await request(app)
        .get('/api/admin/directorate/officers?q=Maheshwar')
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);
      expect(searchRes.body.data.total).toBe(1);
      const chiefUid = searchRes.body.data.items[0].officerUid;

      const detailRes = await request(app)
        .get(`/api/admin/directorate/officers/${chiefUid}`)
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);
      expect(detailRes.body.data.source.asOfDate).toBe('2025-12-08');

      await request(app)
        .patch(`/api/admin/directorate/officers/${chiefUid}/verify`)
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ verificationState: 'verified' })
        .expect(200);

      const auditEntry = await AuditLog.findOne({
        action: 'DIRECTORATE_OFFICER_VERIFIED',
        relatedRecord: chiefUid
      });
      expect(auditEntry).not.toBeNull();
    });
  });

  describe('Dynamic Operational Metrics & Safe Deactivation', () => {
    it('calculates engineers, active cases, and SLA compliance dynamically and returns null for missing SLA/budget', async () => {
      const dept = await Department.create({
        name: 'Solid Waste Management',
        code: 'SWM-TEST',
        verificationStatus: 'awaiting_verification',
        isActive: true
      });

      const emptyDept = await Department.create({
        name: 'Urban Forestry',
        code: 'UF-TEST',
        verificationStatus: 'awaiting_verification',
        isActive: true
      });

      // Assign 2 active field officers to Solid Waste Management
      await User.create([
        {
          userCode: 'USR-ENG-1',
          name: 'Engineer One',
          email: 'eng1@test.local',
          passwordHash: 'hash',
          role: 'field_officer',
          department: 'Solid Waste Management',
          accountStatus: 'Active'
        },
        {
          userCode: 'USR-ENG-2',
          name: 'Engineer Two',
          email: 'eng2@test.local',
          passwordHash: 'hash',
          role: 'field_officer',
          department: 'Solid Waste Management',
          accountStatus: 'Active'
        }
      ]);

      const futureDate = new Date(Date.now() + 48 * 3600 * 1000);
      const pastDate = new Date(Date.now() - 48 * 3600 * 1000);

      await Report.create([
        {
          reportId: 'REP-METRIC-1',
          title: 'Active within SLA',
          category: 'Garbage and Waste Management',
          description: 'Test',
          status: 'In Progress',
          assignedDepartment: 'Solid Waste Management',
          slaTargetDate: futureDate
        },
        {
          reportId: 'REP-METRIC-2',
          title: 'Active overdue',
          category: 'Garbage and Waste Management',
          description: 'Test',
          status: 'Assigned',
          assignedDepartment: 'Solid Waste Management',
          slaTargetDate: pastDate
        },
        {
          reportId: 'REP-METRIC-3',
          title: 'Rejected excluded from SLA & active',
          category: 'Garbage and Waste Management',
          description: 'Test',
          status: 'Rejected by Moderation',
          assignedDepartment: 'Solid Waste Management',
          slaTargetDate: pastDate
        }
      ]);

      const res = await request(app).get('/api/departments').expect(200);
      const swm = res.body.data.find((d) => d.code === dept.code);
      const uf = res.body.data.find((d) => d.code === emptyDept.code);

      expect(swm.engineersCount).toBe(2);
      expect(swm.activeCases).toBe(2);
      expect(swm.slaEligibleCases).toBe(2);
      expect(swm.slaComplianceRate).toBe(50);
      expect(swm.budgetAllocated).toBeNull();
      expect(swm.nodalOfficer).toBeNull();

      expect(uf.engineersCount).toBe(0);
      expect(uf.activeCases).toBe(0);
      expect(uf.slaComplianceRate).toBeNull();
    });

    it('safely deactivates a department without deleting or orphaning linked reports', async () => {
      await Department.create({
        name: 'Roads and Infrastructure',
        code: 'PWD-SAFE',
        isActive: true
      });

      await Report.create({
        reportId: 'REP-LINKED-1',
        title: 'Linked pothole report',
        category: 'Road Damage / Potholes',
        description: 'Test',
        status: 'Assigned',
        assignedDepartment: 'Roads and Infrastructure'
      });

      await request(app)
        .delete('/api/admin/departments/PWD-SAFE')
        .set('Authorization', `Bearer ${admin.token}`)
        .expect(200);

      const deactivated = await Department.findOne({ code: 'PWD-SAFE' });
      expect(deactivated).not.toBeNull();
      expect(deactivated.isActive).toBe(false);

      const linkedReport = await Report.findOne({ reportId: 'REP-LINKED-1' });
      expect(linkedReport).not.toBeNull();
      expect(linkedReport.assignedDepartment).toBe('Roads and Infrastructure');
    });
  });
});
