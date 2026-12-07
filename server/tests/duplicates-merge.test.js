/**
 * tests/duplicates-merge.test.js
 *
 * Phase 3 Duplicate Detection & Authority-Controlled Merge Engine Suite (MongoMemoryReplSet):
 * Covers all 18 required Phase 3 verification cases.
 */

const { app, request, createTestUser } = require('./helpers');
const env = require('../src/config/env');
const Report = require('../src/modules/reports/report.model');
const Ticket = require('../src/modules/tickets/ticket.model');
const MergeRecord = require('../src/modules/duplicates/mergeRecord.model');
const AuditLog = require('../src/modules/audit/auditLog.model');
const AuditChainHead = require('../src/modules/audit/auditChainHead.model');
const Notification = require('../src/modules/notifications/notification.model');
const { verifyChain } = require('../src/modules/audit/audit.service');
const {
  findDuplicateCandidates,
  mergeDuplicateReport,
  unmergeDuplicateReport
} = require('../src/modules/duplicates/duplicates.service');
const { processDuplicateDetectionJob } = require('../src/workers/duplicateDetectionWorker');

// Base coordinate: Bengaluru MG Road (approx)
const BASE_LON = 77.6066;
const BASE_LAT = 12.9756;
// ~20 meters north (~0.00018 deg lat)
const NEAR_LAT = 12.97578;
// ~200 meters north (~0.0018 deg lat)
const FAR_LAT = 12.9774;

describe('Phase 3 Duplicate Detection & Merge Engine Suite', () => {
  let admin;
  let authority;
  let officer;
  let citizenA;
  let citizenB;
  let origFlags;
  let seq = 1;

  beforeEach(async () => {
    origFlags = {
      duplicateDetectionEnabled: env.duplicateDetectionEnabled,
      duplicateRadiusMeters: env.duplicateRadiusMeters,
      duplicateWindowDays: env.duplicateWindowDays,
      inAppNotificationsEnabled: env.inAppNotificationsEnabled,
      emailNotificationsEnabled: env.emailNotificationsEnabled
    };

    env.duplicateDetectionEnabled = true;
    env.duplicateRadiusMeters = 50;
    env.duplicateWindowDays = 30;
    env.inAppNotificationsEnabled = true;
    env.emailNotificationsEnabled = false;

    await Report.init();

    admin = await createTestUser('admin');
    authority = await createTestUser('authority');
    officer = await createTestUser('field_officer', { department: 'Roads and Infrastructure' });
    citizenA = await createTestUser('citizen');
    citizenB = await createTestUser('citizen');
  });

  afterEach(() => {
    env.duplicateDetectionEnabled = origFlags.duplicateDetectionEnabled;
    env.duplicateRadiusMeters = origFlags.duplicateRadiusMeters;
    env.duplicateWindowDays = origFlags.duplicateWindowDays;
    env.inAppNotificationsEnabled = origFlags.inAppNotificationsEnabled;
    env.emailNotificationsEnabled = origFlags.emailNotificationsEnabled;
    jest.restoreAllMocks();
  });

  const createReportWithTicket = async (overrides = {}) => {
    const n = seq++;
    const reportId = overrides.reportId || `REP-2026-30${n}`;
    const ticketNumber = overrides.ticketNumber || `CR-2026-93${n}`;
    const lon = overrides.lon ?? BASE_LON;
    const lat = overrides.lat ?? BASE_LAT;

    const report = await Report.create({
      reportId,
      ticketNumber,
      title: overrides.title || `Pothole near junction ${n}`,
      category: overrides.category || 'Road Damage / Potholes',
      description: overrides.description || 'Large pothole causing traffic slowdown',
      location: overrides.location || 'MG Road Junction',
      wardNumber: overrides.wardNumber || 'Ward 76',
      geo: { type: 'Point', coordinates: [lon, lat] },
      status: overrides.status || 'Reported',
      reportedAt: overrides.reportedAt || new Date(),
      createdBy: overrides.createdBy || citizenA.userCode,
      isAnonymous: Boolean(overrides.isAnonymous),
      moderationStatus: overrides.moderationStatus || 'None',
      flagReason: overrides.flagReason || undefined
    });

    const ticket = await Ticket.create({
      ticketNumber,
      reportIds: [reportId],
      source: 'manual',
      currentStatus: overrides.status || 'Reported',
      urgencyLevel: 'Medium',
      ward: overrides.wardNumber || 'Ward 76',
      category: overrides.category || 'Road Damage / Potholes',
      subject: report.title,
      address: report.location,
      createdBy: overrides.createdBy || citizenA.userCode
    });

    return { report, ticket };
  };

  test('1. Finds same-category reports within configured radius (30-50m)', async () => {
    const { report: r1 } = await createReportWithTicket({ lon: BASE_LON, lat: BASE_LAT });

    const res = await findDuplicateCandidates({
      longitude: BASE_LON,
      latitude: NEAR_LAT,
      category: 'Road Damage / Potholes'
    });

    expect(res.enabled).toBe(true);
    expect(res.radiusMeters).toBe(50);
    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0].reportId).toBe(r1.reportId);
    expect(res.candidates[0].distanceMeters).toBeLessThanOrEqual(50);
  });

  test('2. Excludes reports outside the configured radius', async () => {
    await createReportWithTicket({ lon: BASE_LON, lat: FAR_LAT });

    const res = await findDuplicateCandidates({
      longitude: BASE_LON,
      latitude: BASE_LAT,
      category: 'Road Damage / Potholes',
      radiusMeters: 50
    });

    expect(res.candidates).toHaveLength(0);
  });

  test('3. Excludes reports with different categories even within radius', async () => {
    await createReportWithTicket({ category: 'Water Supply', lon: BASE_LON, lat: NEAR_LAT });

    const res = await findDuplicateCandidates({
      longitude: BASE_LON,
      latitude: BASE_LAT,
      category: 'Road Damage / Potholes'
    });

    expect(res.candidates).toHaveLength(0);
  });

  test('4. Excludes reports outside the recent-report window', async () => {
    const fortyDaysAgo = new Date(Date.now() - 40 * 24 * 60 * 60 * 1000);
    await createReportWithTicket({ reportedAt: fortyDaysAgo, lon: BASE_LON, lat: NEAR_LAT });

    const res = await findDuplicateCandidates({
      longitude: BASE_LON,
      latitude: BASE_LAT,
      category: 'Road Damage / Potholes',
      windowDays: 30
    });

    expect(res.candidates).toHaveLength(0);
  });

  test('5. Excludes the current report via excludeReportId', async () => {
    const { report: r1 } = await createReportWithTicket({ lon: BASE_LON, lat: BASE_LAT });
    const { report: r2 } = await createReportWithTicket({ lon: BASE_LON, lat: NEAR_LAT });

    const res = await findDuplicateCandidates({
      longitude: BASE_LON,
      latitude: BASE_LAT,
      category: 'Road Damage / Potholes',
      excludeReportId: r1.reportId
    });

    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0].reportId).toBe(r2.reportId);
  });

  test('6. Excludes resolved, citizen-confirmed, rejected, and already-duplicate records', async () => {
    await createReportWithTicket({ status: 'Resolved', lon: BASE_LON, lat: NEAR_LAT });
    await createReportWithTicket({ status: 'Citizen-Confirmed', lon: BASE_LON, lat: NEAR_LAT });
    await createReportWithTicket({ status: 'Rejected by Moderation', lon: BASE_LON, lat: NEAR_LAT });
    await createReportWithTicket({ status: 'Duplicate', lon: BASE_LON, lat: NEAR_LAT });
    const { report: active } = await createReportWithTicket({ status: 'In Progress', lon: BASE_LON, lat: NEAR_LAT });

    const res = await findDuplicateCandidates({
      longitude: BASE_LON,
      latitude: BASE_LAT,
      category: 'Road Damage / Potholes'
    });

    expect(res.candidates).toHaveLength(1);
    expect(res.candidates[0].reportId).toBe(active.reportId);
  });

  test('7. Candidate privacy and anonymous reporter protection', async () => {
    await createReportWithTicket({
      lon: BASE_LON,
      lat: NEAR_LAT,
      isAnonymous: true,
      location: '123 Secret Street Apt 4',
      wardNumber: 'Ward 76',
      flagReason: 'Internal moderation note',
      createdBy: citizenA.userCode
    });

    const apiRes = await request(app)
      .post('/api/duplicates/candidates')
      .set('Authorization', `Bearer ${citizenB.token}`)
      .send({
        longitude: BASE_LON,
        latitude: BASE_LAT,
        category: 'Road Damage / Potholes'
      });

    expect(apiRes.status).toBe(200);
    expect(apiRes.body.data.candidates).toHaveLength(1);
    const candidate = apiRes.body.data.candidates[0];
    expect(candidate.createdBy).toBeUndefined();
    expect(candidate.geo).toBeUndefined();
    expect(candidate.flagReason).toBeUndefined();
    expect(candidate.location).toBe('Ward 76');
  });

  test('8. Candidate search does not auto-merge and respects disabled feature flag', async () => {
    const { report: r1 } = await createReportWithTicket({ lon: BASE_LON, lat: NEAR_LAT });

    env.duplicateDetectionEnabled = false;
    const disabledRes = await request(app)
      .post('/api/duplicates/candidates')
      .set('Authorization', `Bearer ${citizenB.token}`)
      .send({
        longitude: BASE_LON,
        latitude: BASE_LAT,
        category: 'Road Damage / Potholes'
      });

    expect(disabledRes.status).toBe(200);
    expect(disabledRes.body.data.enabled).toBe(false);
    expect(disabledRes.body.data.candidates).toHaveLength(0);

    const unchanged = await Report.findOne({ reportId: r1.reportId });
    expect(unchanged.status).toBe('Reported');
    expect(unchanged.canonicalReportId).toBeNull();
  });

  test('9. Authorized merge links duplicate into canonical and preserves both records', async () => {
    const { report: canonical, ticket: canonicalTkt } = await createReportWithTicket();
    const { report: dup, ticket: dupTkt } = await createReportWithTicket({ createdBy: citizenB.userCode });

    const res = await request(app)
      .post('/api/duplicates/merge')
      .set('Authorization', `Bearer ${authority.token}`)
      .send({
        canonicalReportId: canonical.reportId,
        duplicateReportId: dup.reportId,
        reason: 'Same pothole reported 15m apart'
      });

    expect(res.status).toBe(200);
    expect(res.body.data.mergeId).toMatch(/^MRG-/);
    expect(res.body.data.status).toBe('active');

    const [updatedDup, updatedCanonTkt, updatedDupTkt] = await Promise.all([
      Report.findOne({ reportId: dup.reportId }),
      Ticket.findOne({ ticketNumber: canonicalTkt.ticketNumber }),
      Ticket.findOne({ ticketNumber: dupTkt.ticketNumber })
    ]);

    expect(updatedDup.status).toBe('Duplicate');
    expect(updatedDup.canonicalReportId).toBe(canonical.reportId);
    expect(updatedCanonTkt.reportIds).toContain(dup.reportId);
    expect(updatedCanonTkt.mergedTicketNumbers).toContain(dupTkt.ticketNumber);
    expect(updatedDupTkt.currentStatus).toBe('Duplicate');
    expect(updatedDupTkt.canonicalTicketNumber).toBe(canonicalTkt.ticketNumber);
  });

  test('10. Unauthorized roles rejected at both route and service layers', async () => {
    const { report: canonical } = await createReportWithTicket();
    const { report: dup } = await createReportWithTicket();

    const citizenHttp = await request(app)
      .post('/api/duplicates/merge')
      .set('Authorization', `Bearer ${citizenA.token}`)
      .send({
        canonicalReportId: canonical.reportId,
        duplicateReportId: dup.reportId,
        reason: 'Attempt by citizen'
      });
    expect(citizenHttp.status).toBe(403);

    const officerHttp = await request(app)
      .post('/api/duplicates/merge')
      .set('Authorization', `Bearer ${officer.token}`)
      .send({
        canonicalReportId: canonical.reportId,
        duplicateReportId: dup.reportId,
        reason: 'Attempt by field officer'
      });
    expect(officerHttp.status).toBe(403);

    await expect(
      mergeDuplicateReport(
        {
          canonicalReportId: canonical.reportId,
          duplicateReportId: dup.reportId,
          reason: 'Direct service call'
        },
        citizenA.user
      )
    ).rejects.toThrow(/authorized/i);
  });

  test('11. Self-merge is rejected with 400', async () => {
    const { report: r1 } = await createReportWithTicket();

    const res = await request(app)
      .post('/api/duplicates/merge')
      .set('Authorization', `Bearer ${authority.token}`)
      .send({
        canonicalReportId: r1.reportId,
        duplicateReportId: r1.reportId,
        reason: 'Self merge test'
      });

    expect(res.status).toBe(400);
  });

  test('12. Circular merge prevention rejects merging into an already-merged report', async () => {
    const { report: r1 } = await createReportWithTicket();
    const { report: r2 } = await createReportWithTicket();
    const { report: r3 } = await createReportWithTicket();

    await mergeDuplicateReport(
      { canonicalReportId: r1.reportId, duplicateReportId: r2.reportId, reason: 'First merge' },
      authority.user
    );

    await expect(
      mergeDuplicateReport(
        { canonicalReportId: r2.reportId, duplicateReportId: r3.reportId, reason: 'Chained into duplicate' },
        authority.user
      )
    ).rejects.toThrow(/already merged/i);
  });

  test('13. Duplicate merge prevention rejects merging the same duplicate twice', async () => {
    const { report: r1 } = await createReportWithTicket();
    const { report: r2 } = await createReportWithTicket();

    await mergeDuplicateReport(
      { canonicalReportId: r1.reportId, duplicateReportId: r2.reportId, reason: 'First merge' },
      authority.user
    );

    await expect(
      mergeDuplicateReport(
        { canonicalReportId: r1.reportId, duplicateReportId: r2.reportId, reason: 'Second merge' },
        authority.user
      )
    ).rejects.toThrow(/already merged/i);
  });

  test('14. Concurrent merge attempts allow only one merge to succeed', async () => {
    const { report: r1 } = await createReportWithTicket();
    const { report: r2 } = await createReportWithTicket();

    const results = await Promise.allSettled([
      mergeDuplicateReport(
        { canonicalReportId: r1.reportId, duplicateReportId: r2.reportId, reason: 'Concurrent A' },
        authority.user
      ),
      mergeDuplicateReport(
        { canonicalReportId: r1.reportId, duplicateReportId: r2.reportId, reason: 'Concurrent B' },
        admin.user
      )
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);

    const activeMerges = await MergeRecord.countDocuments({
      duplicateReportId: r2.reportId,
      status: 'active'
    });
    expect(activeMerges).toBe(1);
  });

  test('15. Merge audit atomicity rolls back all changes if audit commit fails', async () => {
    const { report: r1, ticket: t1 } = await createReportWithTicket();
    const { report: r2, ticket: t2 } = await createReportWithTicket();

    jest.spyOn(AuditChainHead, 'findOneAndUpdate').mockRejectedValueOnce(
      new Error('Simulated audit head failure')
    );

    await expect(
      mergeDuplicateReport(
        { canonicalReportId: r1.reportId, duplicateReportId: r2.reportId, reason: 'Rollback test' },
        authority.user
      )
    ).rejects.toThrow('Simulated audit head failure');

    const [freshR2, freshT1, freshT2, mergeCount] = await Promise.all([
      Report.findOne({ reportId: r2.reportId }),
      Ticket.findOne({ ticketNumber: t1.ticketNumber }),
      Ticket.findOne({ ticketNumber: t2.ticketNumber }),
      MergeRecord.countDocuments({ duplicateReportId: r2.reportId })
    ]);

    expect(freshR2.status).toBe('Reported');
    expect(freshR2.canonicalReportId).toBeNull();
    expect(freshT1.reportIds).toEqual([r1.reportId]);
    expect(freshT2.currentStatus).toBe('Reported');
    expect(mergeCount).toBe(0);
  });

  test('16. Reversible unmerge restores pre-merge report and ticket state and writes audit', async () => {
    const { report: r1, ticket: t1 } = await createReportWithTicket();
    const { report: r2, ticket: t2 } = await createReportWithTicket({
      status: 'Under Review',
      createdBy: citizenB.userCode
    });

    const mergeRec = await mergeDuplicateReport(
      { canonicalReportId: r1.reportId, duplicateReportId: r2.reportId, reason: 'Initial merge' },
      authority.user
    );

    const unmergeRes = await request(app)
      .post('/api/duplicates/unmerge')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({
        mergeId: mergeRec.mergeId,
        reason: 'Field inspection confirmed separate water mains'
      });

    expect(unmergeRes.status).toBe(200);
    expect(unmergeRes.body.data.status).toBe('reversed');

    const [restoredR2, freshT1, restoredT2] = await Promise.all([
      Report.findOne({ reportId: r2.reportId }),
      Ticket.findOne({ ticketNumber: t1.ticketNumber }),
      Ticket.findOne({ ticketNumber: t2.ticketNumber })
    ]);

    expect(restoredR2.status).toBe('Under Review');
    expect(restoredR2.canonicalReportId).toBeNull();
    expect(freshT1.reportIds).not.toContain(r2.reportId);
    expect(restoredT2.currentStatus).toBe('Under Review');
    expect(restoredT2.canonicalTicketNumber).toBeNull();

    const auditEntry = await AuditLog.findOne({
      action: 'DUPLICATE_UNMERGED',
      relatedRecord: r2.reportId
    });
    expect(auditEntry).toBeTruthy();
  });

  test('17. Notification dispatch on merge/unmerge is idempotent and protects privacy', async () => {
    const { report: r1 } = await createReportWithTicket();
    const { report: r2 } = await createReportWithTicket({
      createdBy: citizenB.userCode,
      isAnonymous: true
    });

    const mergeRec = await mergeDuplicateReport(
      { canonicalReportId: r1.reportId, duplicateReportId: r2.reportId, reason: 'Privacy check' },
      authority.user
    );

    const notifs = await Notification.find({
      recipientId: citizenB.user._id,
      type: 'duplicate_merged'
    });
    expect(notifs).toHaveLength(1);
    expect(notifs[0].message).not.toContain(String(BASE_LON));
    expect(notifs[0].message).not.toContain(citizenB.user.email);

    await unmergeDuplicateReport(
      { mergeId: mergeRec.mergeId, reason: 'Reversal check' },
      authority.user
    );
    const unmergeNotifs = await Notification.find({
      recipientId: citizenB.user._id,
      type: 'duplicate_unmerged'
    });
    expect(unmergeNotifs).toHaveLength(1);
  });

  test('18. Worker candidate discovery never auto-merges and audit chain stays valid', async () => {
    const { report: r1 } = await createReportWithTicket({ lon: BASE_LON, lat: BASE_LAT });
    const { report: r2 } = await createReportWithTicket({ lon: BASE_LON, lat: NEAR_LAT });

    const jobRes = await processDuplicateDetectionJob({
      id: 'dup-job-1',
      data: { reportId: r2.reportId }
    });
    expect(jobRes.status).toBe('completed');
    expect(jobRes.candidateCount).toBe(1);

    // Worker must NOT auto-merge
    const freshR2 = await Report.findOne({ reportId: r2.reportId });
    expect(freshR2.status).toBe('Reported');
    expect(freshR2.canonicalReportId).toBeNull();

    // Merge + Unmerge + verifyChain()
    const mergeRec = await mergeDuplicateReport(
      { canonicalReportId: r1.reportId, duplicateReportId: r2.reportId, reason: 'Chain check' },
      authority.user
    );
    await unmergeDuplicateReport(
      { mergeId: mergeRec.mergeId, reason: 'Chain check reversal' },
      authority.user
    );

    const verification = await verifyChain();
    expect(verification.status).toBe('intact');
    expect(verification.count).toBeGreaterThanOrEqual(2);
  });
});
