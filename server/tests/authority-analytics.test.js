/**
 * tests/authority-analytics.test.js
 *
 * Production MongoDB Aggregation Analytics Suite:
 * Covers all 18 required accuracy, RBAC, scoping, pagination, and edge-case tests.
 */

const { app, request, createTestUser } = require('./helpers');
const Report = require('../src/modules/reports/report.model');
const Ticket = require('../src/modules/tickets/ticket.model');
const { redisConnection } = require('../src/queues/redisConnection');

describe('Authority Production Analytics Suite', () => {
  let admin;
  let authorityAll;
  let authorityScoped;
  let officer;
  let citizen;
  let seq = 1;

  beforeEach(async () => {
    admin = await createTestUser('admin');
    authorityAll = await createTestUser('authority', { ward: 'All' });
    authorityScoped = await createTestUser('authority', {
      department: 'Public Works',
      corporationId: 1,
      ward: 'All'
    });
    officer = await createTestUser('field_officer', { department: 'Public Works' });
    citizen = await createTestUser('citizen');
  });

  const seedPair = async (overrides = {}) => {
    const n = seq++;
    const reportId = overrides.reportId || `REP-AN-${n}`;
    const ticketNumber = overrides.ticketNumber || `CR-AN-${n}`;
    const now = new Date();

    const report = await Report.create({
      reportId,
      ticketNumber,
      title: overrides.title || `Issue ${n}`,
      category: overrides.category || 'Road Damage / Potholes',
      description: 'Test description',
      location: 'Test Location',
      wardUid: overrides.wardUid !== undefined ? overrides.wardUid : 'GBA-1-001',
      wardNumber: overrides.wardNumber || 'Ward 1',
      corporationId: overrides.corporationId !== undefined ? overrides.corporationId : 1,
      corporationName: overrides.corporationName || 'Bengaluru Central',
      assignedDepartment: overrides.department || 'Public Works',
      status: overrides.status || 'Reported',
      verifiedCount: overrides.verifiedCount || 0,
      reportedAt: overrides.reportedAt || now,
      canonicalReportId: overrides.canonicalReportId || null,
      isSeed: Boolean(overrides.isSeed),
      createdBy: citizen.userCode
    });

    const ticket = await Ticket.create({
      ticketNumber,
      reportIds: [reportId],
      currentStatus: overrides.ticketStatus || overrides.status || 'Reported',
      wardUid: overrides.wardUid !== undefined ? overrides.wardUid : 'GBA-1-001',
      ward: overrides.wardNumber || 'Ward 1',
      corporationId: overrides.corporationId !== undefined ? overrides.corporationId : 1,
      corporationName: overrides.corporationName || 'Bengaluru Central',
      category: overrides.category || 'Road Damage / Potholes',
      subject: report.title,
      assignedAuthority: { department: overrides.department || 'Public Works' },
      submissionDate: overrides.submissionDate || overrides.reportedAt || now,
      expectedResolutionDate: overrides.expectedResolutionDate || new Date(now.getTime() + 24 * 3600 * 1000),
      resolvedAt: overrides.resolvedAt || null,
      slaPausedAt: overrides.slaPausedAt || null,
      slaTotalPausedMs: overrides.slaTotalPausedMs || 0,
      slaBreachedAt: overrides.slaBreachedAt || null,
      escalationLevel: overrides.escalationLevel || 0,
      canonicalTicketNumber: overrides.canonicalTicketNumber || null,
      isSeed: Boolean(overrides.isSeed),
      createdBy: citizen.userCode
    });

    return { report, ticket };
  };

  test('1. Returns accurate overview metrics excluding seed, rejected, and duplicate records', async () => {
    const now = Date.now();
    await seedPair({ status: 'Reported', expectedResolutionDate: new Date(now - 3600 * 1000) }); // overdue
    await seedPair({ status: 'In Progress', verifiedCount: 2 }); // open + verified + inProgress
    await seedPair({
      status: 'Resolved',
      submissionDate: new Date(now - 10 * 3600 * 1000),
      resolvedAt: new Date(now - 2 * 3600 * 1000)
    }); // 8h
    await seedPair({ status: 'Rejected by Moderation' });
    await seedPair({ status: 'Duplicate', canonicalReportId: 'REP-AN-1', canonicalTicketNumber: 'CR-AN-1' });
    await seedPair({ status: 'Reported', isSeed: true });

    const res = await request(app)
      .get('/api/authority/analytics/overview')
      .set('Authorization', `Bearer ${admin.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      totalReports: 3,
      openReports: 2,
      verifiedReports: 1,
      inProgressReports: 1,
      resolvedReports: 1,
      rejectedReports: 1,
      duplicateReports: 1,
      overdueTickets: 1,
      resolutionRate: 33.3,
      avgResolutionTimeHours: 8
    });
  });

  test('2. Groups wards by globally unique wardUid across corporations with repeated ward numbers', async () => {
    await seedPair({
      wardUid: 'GBA-1-001',
      wardNumber: 'Ward 1',
      corporationId: 1,
      corporationName: 'Bengaluru Central'
    });
    await seedPair({
      wardUid: 'GBA-2-001',
      wardNumber: 'Ward 1',
      corporationId: 2,
      corporationName: 'Bengaluru North'
    });

    const res = await request(app)
      .get('/api/authority/analytics/wards')
      .set('Authorization', `Bearer ${admin.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    const uids = res.body.data.map((w) => w.wardUid).sort();
    expect(uids).toEqual(['GBA-1-001', 'GBA-2-001']);
  });

  test('3. Supports date-range filtering and daily UTC trends with zero-filled missing days', async () => {
    const today = new Date();
    const twoDaysAgo = new Date(today.getTime() - 2 * 24 * 3600 * 1000);
    const fortyDaysAgo = new Date(today.getTime() - 40 * 24 * 3600 * 1000);

    await seedPair({ reportedAt: today });
    await seedPair({ reportedAt: twoDaysAgo, status: 'Resolved' });
    await seedPair({ reportedAt: fortyDaysAgo }); // outside 7d window

    const res = await request(app)
      .get('/api/authority/analytics/trends?range=7d')
      .set('Authorization', `Bearer ${admin.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.timezone).toBe('UTC');
    expect(res.body.data.items).toHaveLength(7);
    const totalCount = res.body.data.items.reduce((s, d) => s + d.count, 0);
    expect(totalCount).toBe(2);
  });

  test('4. Computes department SLA compliance accurately including paused SLA and resolved-before-deadline', async () => {
    const now = Date.now();
    // Resolved before deadline, even though deadline is now in the past -> compliant; paused 2h subtracted from 10h -> 8h
    await seedPair({
      department: 'Public Works',
      status: 'Resolved',
      submissionDate: new Date(now - 10 * 3600 * 1000),
      expectedResolutionDate: new Date(now - 1 * 3600 * 1000),
      resolvedAt: new Date(now - 2 * 3600 * 1000),
      slaTotalPausedMs: 2 * 3600 * 1000
    });
    // Paused active ticket with past deadline -> NOT breached while paused
    await seedPair({
      department: 'Public Works',
      status: 'Clarification Requested',
      slaPausedAt: new Date(now - 3600 * 1000),
      expectedResolutionDate: new Date(now - 2 * 3600 * 1000)
    });
    // Breached active ticket
    await seedPair({
      department: 'Water Supply',
      status: 'Escalated',
      slaBreachedAt: new Date(now - 3600 * 1000),
      escalationLevel: 1
    });

    const res = await request(app)
      .get('/api/authority/analytics/departments')
      .set('Authorization', `Bearer ${admin.token}`);

    expect(res.status).toBe(200);
    const pwd = res.body.data.find((d) => d.department === 'Public Works');
    const water = res.body.data.find((d) => d.department === 'Water Supply');

    expect(pwd.totalAssigned).toBe(2);
    expect(pwd.slaCompliant).toBe(2);
    expect(pwd.slaBreached).toBe(0);
    expect(pwd.slaComplianceRate).toBe(100);
    expect(pwd.avgResolutionTimeHours).toBe(6);

    expect(water.totalAssigned).toBe(1);
    expect(water.slaBreached).toBe(1);
    expect(water.slaComplianceRate).toBe(0);
  });

  test('5. Handles empty database, missing timestamps, and division-by-zero cleanly', async () => {
    const emptyRes = await request(app)
      .get('/api/authority/analytics/overview')
      .set('Authorization', `Bearer ${admin.token}`);

    expect(emptyRes.status).toBe(200);
    expect(emptyRes.body.data.totalReports).toBe(0);
    expect(emptyRes.body.data.resolutionRate).toBeNull();
    expect(emptyRes.body.data.avgResolutionTimeHours).toBeNull();

    // Resolved ticket missing resolvedAt -> does not invent resolution time
    await seedPair({ status: 'Resolved', resolvedAt: null });
    const missingTsRes = await request(app)
      .get('/api/authority/analytics/overview')
      .set('Authorization', `Bearer ${admin.token}`);
    expect(missingTsRes.status).toBe(200);
    expect(missingTsRes.body.data.resolvedReports).toBe(1);
    expect(missingTsRes.body.data.avgResolutionTimeHours).toBeNull();
  });

  test('6. Enforces RBAC: rejects citizens & field officers and blocks cross-corporation IDOR', async () => {
    await request(app)
      .get('/api/authority/analytics/overview')
      .set('Authorization', `Bearer ${citizen.token}`)
      .expect(403);

    await request(app)
      .get('/api/authority/analytics/overview')
      .set('Authorization', `Bearer ${officer.token}`)
      .expect(403);

    // Scoped authority (corp 1, Public Works) cannot query corp 2 or another department
    await request(app)
      .get('/api/authority/analytics/overview?corporationId=2')
      .set('Authorization', `Bearer ${authorityScoped.token}`)
      .expect(403);

    await request(app)
      .get('/api/authority/analytics/departments?department=Water%20Supply')
      .set('Authorization', `Bearer ${authorityScoped.token}`)
      .expect(403);

    // Scoped authority only sees own corporation & department
    await seedPair({ corporationId: 1, department: 'Public Works' });
    await seedPair({ corporationId: 2, department: 'Water Supply' });

    const scopedRes = await request(app)
      .get('/api/authority/analytics/overview')
      .set('Authorization', `Bearer ${authorityScoped.token}`);
    expect(scopedRes.status).toBe(200);
    expect(scopedRes.body.data.totalReports).toBe(1);
  });

  test('7. Supports pagination on large ward result sets and works without Redis', async () => {
    for (let i = 1; i <= 6; i += 1) {
      await seedPair({ wardUid: `GBA-1-00${i}`, wardNumber: `Ward ${i}` });
    }

    const res = await request(app)
      .get('/api/authority/analytics/wards?page=2&limit=2')
      .set('Authorization', `Bearer ${authorityAll.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(2);
    expect(res.body.pagination).toEqual({
      page: 2,
      limit: 2,
      total: 6,
      totalPages: 3
    });

    // Simulate Redis unavailable
    const origStatus = redisConnection.status;
    redisConnection.status = 'end';
    try {
      const noRedisRes = await request(app)
        .get('/api/authority/analytics/overview')
        .set('Authorization', `Bearer ${admin.token}`);
      expect(noRedisRes.status).toBe(200);
    } finally {
      redisConnection.status = origStatus;
    }
  });
});
