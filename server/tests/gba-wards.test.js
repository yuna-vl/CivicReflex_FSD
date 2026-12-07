require('./setup');
const { app, request, createTestUser } = require('./helpers');
const Ward = require('../src/modules/wards/ward.model');
const WardImportLog = require('../src/modules/wards/wardImportLog.model');
const Report = require('../src/modules/reports/report.model');
const Ticket = require('../src/modules/tickets/ticket.model');
const {
  parseGbaKml,
  runGbaImport,
  rollbackGbaImport,
  DEFAULT_KML_PATH
} = require('../src/modules/wards/gbaImporter');
const { detectWardByCoordinates } = require('../src/modules/wards/wardDetection.service');
const { migrateLegacyRecords } = require('../src/modules/wards/legacyMigration.service');

const createUserWithToken = async (role = 'citizen') => {
  return createTestUser(role);
};

describe('GBA 369-Ward Integration Suite', () => {
  // 1, 2, 3: Source KML parsing, corporation counts, uniqueness, and GeoJSON geometry validation
  it('parses the December 2025 GBA KML with 369 unique wards across 5 corporations and valid GeoJSON', () => {
    const records = parseGbaKml(DEFAULT_KML_PATH);
    expect(records).toHaveLength(369);

    const corpCounts = records.reduce((acc, r) => {
      acc[r.corporationId] = (acc[r.corporationId] || 0) + 1;
      return acc;
    }, {});
    expect(corpCounts).toEqual({
      1: 63,
      2: 72,
      3: 50,
      4: 72,
      5: 112
    });

    const uids = new Set(records.map((r) => r.wardUid));
    expect(uids.size).toBe(369);

    records.forEach((rec) => {
      expect(['Polygon', 'MultiPolygon']).toContain(rec.geometry.type);
      expect(rec.division).toBeTruthy();
      expect(rec.subdivision).toBeTruthy();
      expect(rec.populationCensusYear).toBe(2011);
      expect(rec.bbox).toHaveLength(4);
      expect(rec.centroid.type).toBe('Point');
    });
  });

  // 4 & 5: Idempotent import & dry-run behavior
  it('supports dry-run without writing and idempotent apply preserving operational assignments', async () => {
    const dryRunResult = await runGbaImport({
      kmlPath: DEFAULT_KML_PATH,
      apply: false,
      executedBy: 'jest-runner'
    });
    expect(dryRunResult.mode).toBe('dry-run');
    expect(dryRunResult.summary.newWards).toBe(369);
    expect(await Ward.countDocuments({})).toBe(0);

    const firstApply = await runGbaImport({
      kmlPath: DEFAULT_KML_PATH,
      apply: true,
      confirm: true,
      executedBy: 'jest-runner'
    });
    expect(firstApply.mode).toBe('apply');
    expect(await Ward.countDocuments({})).toBe(369);

    // Assign operational fields on one ward
    await Ward.updateOne(
      { wardUid: 'GBA-1-001' },
      { $set: { assignedAuthority: 'Chief Engineer Central', fieldOfficers: ['Officer A'], status: 'Under Revision' } }
    );

    // Re-import idempotently
    const secondApply = await runGbaImport({
      kmlPath: DEFAULT_KML_PATH,
      apply: true,
      confirm: true,
      executedBy: 'jest-runner'
    });
    expect(secondApply.mode).toBe('apply');
    expect(await Ward.countDocuments({})).toBe(369);

    const updated = await Ward.findOne({ wardUid: 'GBA-1-001' }).lean();
    expect(updated.assignedAuthority).toBe('Chief Engineer Central');
    expect(updated.fieldOfficers).toEqual(['Officer A']);
    expect(updated.status).toBe('Under Revision');
  });

  // 6: Snapshot rollback test
  it('rolls back an import using its stored snapshot', async () => {
    await Ward.create({
      wardUid: 'GBA-1-001',
      corporationId: '1',
      corporationCode: 'CC',
      corporationName: 'Bengaluru Central City Corporation',
      wardNo: 1,
      wardNumber: 'GBA-1-001',
      wardName: 'Pre-Import Snapshot Ward',
      status: 'Active',
      geometry: {
        type: 'Polygon',
        coordinates: [[[77.58, 12.97], [77.59, 12.97], [77.59, 12.98], [77.58, 12.98], [77.58, 12.97]]]
      }
    });

    const applied = await runGbaImport({
      kmlPath: DEFAULT_KML_PATH,
      apply: true,
      confirm: true,
      executedBy: 'jest-runner'
    });
    expect(await Ward.countDocuments({})).toBe(369);

    const rolledBack = await rollbackGbaImport(applied.importId);
    expect(rolledBack.restoredCount).toBe(1);
    expect(await Ward.countDocuments({})).toBe(1);
    const restored = await Ward.findOne({ wardUid: 'GBA-1-001' }).lean();
    expect(restored.wardName).toBe('Pre-Import Snapshot Ward');
  });

  // 7, 8, 9, 10: GPS ward detection, outside boundary, ambiguous overlap, and client ward spoofing rejection
  it('detects ward via GPS, handles outside/ambiguous coordinates as Unassigned, and rejects client ward spoofing', async () => {
    await runGbaImport({
      kmlPath: DEFAULT_KML_PATH,
      apply: true,
      confirm: true,
      executedBy: 'jest-runner'
    });

    // Inside Bengaluru (Vidhana Soudha area ~ 12.9796, 77.5912)
    const insideRes = await request(app).get('/api/wards/detect?lat=12.9796&lng=77.5912');
    expect(insideRes.status).toBe(200);
    expect(insideRes.body.data.wardAssignmentStatus).toBe('assigned');
    expect(insideRes.body.data.wardUid).toMatch(/^GBA-\d-\d{3}$/);

    // Outside Bengaluru (Mumbai ~ 19.0760, 72.8777)
    const outsideRes = await request(app).get('/api/wards/detect?lat=19.0760&lng=72.8777');
    expect(outsideRes.status).toBe(200);
    expect(outsideRes.body.data.wardAssignmentStatus).toBe('unassigned');
    expect(outsideRes.body.data.wardUid).toBeNull();

    // Ambiguous overlapping ward test
    await Ward.create({
      wardUid: 'GBA-9-999',
      corporationId: 5,
      corporationCode: 'West',
      corporationName: 'Bengaluru West City Corporation',
      wardNo: 999,
      wardNumber: 'GBA-9-999',
      wardName: 'Synthetic Overlap Ward',
      status: 'Active',
      geometry: {
        type: 'Polygon',
        coordinates: [[[77.50, 12.90], [77.65, 12.90], [77.65, 13.05], [77.50, 13.05], [77.50, 12.90]]]
      }
    });
    const ambiguous = await detectWardByCoordinates(12.9796, 77.5912);
    expect(ambiguous.wardAssignmentStatus).toBe('ambiguous');
    expect(ambiguous.candidates.length).toBeGreaterThan(1);
    await Ward.deleteOne({ wardUid: 'GBA-9-999' });

    // Client spoofing test: client sends fictional wardNumber & wrong corporationId, server overrides from GPS
    const { token: citizenToken } = await createUserWithToken('citizen');
    const createRes = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({
        category: 'roads',
        subcategory: 'Pothole Repair',
        title: 'GPS authoritative test pothole',
        description: 'Testing server authoritative GBA ward assignment from coordinates.',
        landmark: 'Near Vidhana Soudha',
        wardNumber: 'Ward 14 (South Zone)',
        corporationId: 999,
        latitude: 12.9796,
        longitude: 77.5912
      });
    expect(createRes.status).toBe(201);
    expect(createRes.body.data.wardUid).toBe(insideRes.body.data.wardUid);
    expect(createRes.body.data.corporationName).toBe(insideRes.body.data.corporationName);
    expect(createRes.body.data.wardAssignmentStatus).toBe('assigned');
  });

  // 11 & 12: Legacy ward preservation + Report & Ticket migration
  it('migrates legacy reports and tickets safely, preserving legacyWard and marking unresolved as Unassigned', async () => {
    await runGbaImport({
      kmlPath: DEFAULT_KML_PATH,
      apply: true,
      confirm: true,
      executedBy: 'jest-runner'
    });

    const { user } = await createUserWithToken('citizen');
    const withGps = await Report.create({
      reportId: 'RPT-MIG-1',
      ticketNumber: 'CR-2026-9901',
      title: 'Legacy report with GPS',
      category: 'Roads',
      subcategory: 'Pothole',
      description: 'Has valid coordinates in Bengaluru.',
      location: 'Vidhana Soudha',
      wardNumber: 'Ward 08 (Central Zone)',
      geo: { type: 'Point', coordinates: [77.5912, 12.9796] },
      createdBy: user._id
    });
    const withoutGps = await Report.create({
      reportId: 'RPT-MIG-2',
      ticketNumber: 'CR-2026-9902',
      title: 'Legacy report without GPS',
      category: 'Sanitation',
      subcategory: 'Overflow',
      description: 'No GPS coordinates supplied.',
      location: 'Unknown Street',
      wardNumber: 'Ward 14 (South Zone)',
      createdBy: user._id
    });
    await Ticket.create({
      ticketNumber: 'CR-2026-9901',
      reportIds: ['RPT-MIG-1'],
      citizenId: user._id,
      ward: 'Ward 08 (Central Zone)',
      category: 'Roads',
      subject: 'Legacy ticket with GPS',
      address: 'Vidhana Soudha',
      timeline: [{ stage: 'Reported', title: 'Filed', description: 'Original history', actorName: 'Citizen' }]
    });
    await Ticket.create({
      ticketNumber: 'CR-2026-9902',
      reportIds: ['RPT-MIG-2'],
      citizenId: user._id,
      ward: 'Ward 14 (South Zone)',
      category: 'Sanitation',
      subject: 'Legacy ticket without GPS',
      address: 'Unknown Street'
    });

    const migRes = await migrateLegacyRecords({ apply: true });
    expect(migRes.reportsGpsAssigned).toBe(1);
    expect(migRes.reportsUnassigned).toBe(1);

    const updatedWithGps = await Report.findById(withGps._id).lean();
    expect(updatedWithGps.legacyWard).toBe('Ward 08 (Central Zone)');
    expect(updatedWithGps.wardAssignmentStatus).toBe('assigned');
    expect(updatedWithGps.wardUid).toMatch(/^GBA-\d-\d{3}$/);

    const updatedWithoutGps = await Report.findById(withoutGps._id).lean();
    expect(updatedWithoutGps.legacyWard).toBe('Ward 14 (South Zone)');
    expect(updatedWithoutGps.wardNumber).toBe('Unassigned');
    expect(updatedWithoutGps.wardAssignmentStatus).toBe('unassigned');

    const updatedTicket = await Ticket.findOne({ ticketNumber: 'CR-2026-9901' }).lean();
    expect(updatedTicket.legacyWard).toBe('Ward 08 (Central Zone)');
    expect(updatedTicket.wardUid).toBe(updatedWithGps.wardUid);
    expect(updatedTicket.timeline.length).toBeGreaterThanOrEqual(1);
  });

  // 13, 14, 15: Admin authorization, corporation filtering, and dashboard stats
  it('enforces admin ward authorization, supports corporation filtering, and computes non-duplicated dashboard stats', async () => {
    await runGbaImport({
      kmlPath: DEFAULT_KML_PATH,
      apply: true,
      confirm: true,
      executedBy: 'jest-runner'
    });

    const { token: citizenToken } = await createUserWithToken('citizen');
    const { user: adminUser, token: adminToken } = await createUserWithToken('admin');

    // Non-admin cannot PATCH admin wards
    const forbidden = await request(app)
      .patch('/api/admin/wards/GBA-1-001')
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({ status: 'Under Revision' });
    expect(forbidden.status).toBe(403);

    // Corporation filtering on public /api/wards
    const corpRes = await request(app).get('/api/wards?corporationId=3');
    expect(corpRes.status).toBe(200);
    expect(corpRes.body.data).toHaveLength(50);

    // Dashboard stats aggregation excluding Rejected and including Unassigned
    await Report.create([
      {
        reportId: 'RPT-STAT-1',
        ticketNumber: 'CR-2026-8001',
        title: 'East Corp Report',
        category: 'Roads',
        subcategory: 'Pothole',
        description: 'Test',
        location: 'East',
        wardNumber: 'Ward 1',
        wardUid: 'GBA-3-001',
        corporationId: 3,
        corporationName: 'Bengaluru East City Corporation',
        status: 'Reported',
        createdBy: adminUser._id
      },
      {
        reportId: 'RPT-STAT-2',
        ticketNumber: 'CR-2026-8002',
        title: 'Unassigned Report',
        category: 'Roads',
        subcategory: 'Pothole',
        description: 'Test',
        location: 'Outside',
        wardNumber: 'Unassigned',
        wardAssignmentStatus: 'unassigned',
        status: 'Resolved',
        createdBy: adminUser._id
      },
      {
        reportId: 'RPT-STAT-3',
        ticketNumber: 'CR-2026-8003',
        title: 'Rejected Report',
        category: 'Roads',
        subcategory: 'Pothole',
        description: 'Test',
        location: 'East',
        wardNumber: 'Ward 1',
        wardUid: 'GBA-3-001',
        corporationId: 3,
        corporationName: 'Bengaluru East City Corporation',
        status: 'Reported',
        moderationStatus: 'Rejected',
        createdBy: adminUser._id
      }
    ]);

    const statsRes = await request(app)
      .get('/api/admin/overview')
      .set('Authorization', `Bearer ${adminToken}`);
    expect(statsRes.status).toBe(200);
    expect(statsRes.body.data.wards).toBe(369);
    expect(statsRes.body.data.reports).toBe(2);
    const byCorp = statsRes.body.data.byCorporation;
    const totalCounted = byCorp.reduce((sum, c) => sum + c.total, 0);
    // Only 2 non-rejected reports should be counted
    expect(totalCounted).toBe(2);
    expect(byCorp.some((c) => c.corporationId === 3 && c.total === 1)).toBe(true);
    expect(byCorp.some((c) => c._id === 'Unassigned' && c.total === 1)).toBe(true);
  });

  // 16: Partial unique indexes & coexistence with multiple legacy null-wardUid documents
  it('supports partial unique indexes so multiple legacy null-wardUid wards coexist with 369 GBA wards', async () => {
    await Ward.syncIndexes();
    const indexes = await Ward.collection.indexes();
    const wardUidIdx = indexes.find((i) => i.name === 'wardUid_1');
    const corpWardIdx = indexes.find((i) => i.name === 'corporationId_1_wardNo_1');
    expect(wardUidIdx.unique).toBe(true);
    expect(wardUidIdx.partialFilterExpression).toEqual({ wardUid: { $type: 'string' } });
    expect(corpWardIdx.unique).toBe(true);
    expect(corpWardIdx.partialFilterExpression).toEqual({
      corporationId: { $type: 'number' },
      wardNo: { $type: 'number' }
    });

    // Insert 6 legacy wards with null GBA identifiers (insert directly to simulate pre-GBA documents)
    await Ward.collection.insertMany([
      { wardNumber: 'Ward 14', wardName: 'M.G. Road & Shanthi Nagar', zone: 'South Zone', isSeed: false, status: 'Active' },
      { wardNumber: 'Ward 08', wardName: 'Gandhi Market & Shastri Nagar', zone: 'Central Zone', isSeed: false, status: 'Active' },
      { wardNumber: 'Ward 22', wardName: 'Sector 4 Link & North Hub', zone: 'North Zone', isSeed: false, status: 'Active' },
      { wardNumber: 'Ward 11', wardName: 'Subhash Nagar & Industrial Basin', zone: 'West Zone', isSeed: false, status: 'Active' },
      { wardNumber: 'Ward 03', wardName: 'Central Bus Terminal & Station Area', zone: 'Central Zone', isSeed: false, status: 'Active' },
      { wardNumber: 'Ward 05', wardName: 'Eastern Lakeview Extension', zone: 'East Zone', isSeed: false, status: 'Active' }
    ]);

    const res = await runGbaImport({
      kmlPath: DEFAULT_KML_PATH,
      apply: true,
      confirm: true,
      executedBy: 'jest-runner'
    });
    expect(res.summary.newWards).toBe(369);
    expect(res.summary.potentiallyRemoved).toBe(6);
    expect(await Ward.countDocuments({})).toBe(375);
  });

  // 17: Unresolved source discrepancy flagging (East Ward 49 & West Wards 19-21)
  it('preserves original KML names and flags documented source discrepancies on East 49 and West 19-21', async () => {
    await runGbaImport({
      kmlPath: DEFAULT_KML_PATH,
      apply: true,
      confirm: true,
      executedBy: 'jest-runner'
    });

    const east49 = await Ward.findOne({ wardUid: 'GBA-3-049' }).lean();
    expect(east49.wardName).toBe('Shivanasamudra Ward');
    expect(east49.sourceDiscrepancy.hasDiscrepancy).toBe(true);
    expect(east49.sourceDiscrepancy.status).toBe('documented_exception');
    expect(east49.sourceDiscrepancy.alternateName).toBe('Doddakannelli Ward');

    const west19 = await Ward.findOne({ wardUid: 'GBA-5-019' }).lean();
    const west20 = await Ward.findOne({ wardUid: 'GBA-5-020' }).lean();
    const west21 = await Ward.findOne({ wardUid: 'GBA-5-021' }).lean();
    expect(west19.sourceDiscrepancy.hasDiscrepancy).toBe(true);
    expect(west20.sourceDiscrepancy.hasDiscrepancy).toBe(true);
    expect(west21.sourceDiscrepancy.hasDiscrepancy).toBe(true);
  });

  // 18: Exact 8-report & 8-ticket Atlas migration simulation + idempotent rerunnability
  it('migrates all 7 GPS reports accurately, marks REP-2026-1009 Unassigned, preserves history, and is safely rerunnable', async () => {
    await runGbaImport({
      kmlPath: DEFAULT_KML_PATH,
      apply: true,
      confirm: true,
      executedBy: 'jest-runner'
    });

    const { user } = await createUserWithToken('citizen');
    const fixtures = [
      { reportId: 'REP-2026-1002', ticketNumber: 'CR-2026-9002', wardNumber: 'Ward 14', status: 'In Progress', coords: [77.6245, 12.9352], expectedUid: 'GBA-4-028' },
      { reportId: 'REP-2026-1003', ticketNumber: 'CR-2026-9003', wardNumber: 'Ward 14', status: 'In Progress', coords: [77.606432, 12.936188], expectedUid: 'GBA-4-022' },
      { reportId: 'REP-2026-1004', ticketNumber: 'CR-2026-9004', wardNumber: 'Ward 14', status: 'Assigned', coords: [77.6245, 12.9352], expectedUid: 'GBA-4-028' },
      { reportId: 'REP-2026-1005', ticketNumber: 'CR-2026-9005', wardNumber: 'Ward 14', status: 'Assigned', coords: [77.565372, 12.940622], expectedUid: 'GBA-1-042' },
      { reportId: 'REP-2026-1006', ticketNumber: 'CR-2026-9006', wardNumber: 'Ward 14', status: 'Resolved', coords: [77.566752, 12.941057], expectedUid: 'GBA-5-103' },
      { reportId: 'REP-2026-1007', ticketNumber: 'CR-2026-9007', wardNumber: 'Ward 22', status: 'Assigned', coords: [77.563758, 12.939349], expectedUid: 'GBA-5-102' },
      { reportId: 'REP-2026-1008', ticketNumber: 'CR-2026-9008', wardNumber: 'Ward 14', status: 'Reported', coords: [77.6245, 12.9352], expectedUid: 'GBA-4-028' },
      { reportId: 'REP-2026-1009', ticketNumber: 'CR-2026-9009', wardNumber: 'Ward 22', status: 'Reported', coords: null, expectedUid: null }
    ];

    for (const f of fixtures) {
      await Report.create({
        reportId: f.reportId,
        ticketNumber: f.ticketNumber,
        title: `Test ${f.reportId}`,
        category: 'Roads',
        subcategory: 'Pothole',
        description: 'Pre-migration test report.',
        location: 'Bengaluru',
        wardNumber: f.wardNumber,
        status: f.status,
        ...(f.coords ? { geo: { type: 'Point', coordinates: f.coords } } : {}),
        createdBy: user._id,
        actionsTaken: [{ timestamp: new Date(), action: 'Initial filing' }]
      });
      await Ticket.create({
        ticketNumber: f.ticketNumber,
        reportIds: [f.reportId],
        citizenId: user._id,
        ward: f.wardNumber,
        category: 'Roads',
        subject: `Ticket ${f.ticketNumber}`,
        address: 'Bengaluru',
        currentStatus: f.status,
        timeline: [{ stage: 'Reported', title: 'Initial', description: 'Preserved', actorName: 'Citizen' }]
      });
    }

    const mig1 = await migrateLegacyRecords({ apply: true, executedBy: 'jest-runner' });
    expect(mig1.reportsScanned).toBe(8);
    expect(mig1.reportsGpsAssigned).toBe(7);
    expect(mig1.reportsUnassigned).toBe(1);
    expect(mig1.ticketsUpdated).toBe(8);

    for (const f of fixtures) {
      const r = await Report.findOne({ reportId: f.reportId }).lean();
      const t = await Ticket.findOne({ ticketNumber: f.ticketNumber }).lean();
      expect(r.legacyWard).toBe(f.wardNumber);
      expect(r.status).toBe(f.status);
      expect(r.wardUid ?? null).toBe(f.expectedUid);
      expect(r.actionsTaken.length).toBe(2);
      expect(t.legacyWard).toBe(f.wardNumber);
      expect(t.currentStatus).toBe(f.status);
      expect(t.wardUid ?? null).toBe(f.expectedUid);
      expect(t.timeline.length).toBe(1);
    }

    const r1009 = await Report.findOne({ reportId: 'REP-2026-1009' }).lean();
    expect(r1009.wardNumber).toBe('Unassigned');
    expect(r1009.wardAssignmentStatus).toBe('unassigned');

    // Rerunning migration is a safe no-op with zero duplicate timeline/action entries
    const mig2 = await migrateLegacyRecords({ apply: true, executedBy: 'jest-runner' });
    expect(mig2.reportsScanned).toBe(0);
    expect(mig2.ticketsUpdated).toBe(0);
  });
});
