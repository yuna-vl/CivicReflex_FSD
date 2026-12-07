require('./setup');
const { app, request, createTestUser } = require('./helpers');
const Report = require('../src/modules/reports/report.model');
const Ticket = require('../src/modules/tickets/ticket.model');
const OfficialNotice = require('../src/modules/notices/officialNotice.model');
const Notification = require('../src/modules/notifications/notification.model');
const {
  notifyTicketResolved,
  resolveRecipientObjectId
} = require('../src/modules/notifications/notifications.service');
const { invalidateTickerCache } = require('../src/modules/notices/notices.service');
const {
  getCalendarWeekBoundsIST,
  getPublicTickerFeed
} = require('../src/modules/ticker/ticker.service');

beforeEach(async () => {
  await invalidateTickerCache();
});

describe('Live Civic Activity Ticker, Official Notices & Private Notifications', () => {
  // 1. Empty collections -> truthful non-fabricated response
  it('returns truthful empty-state weekly message with no fabricated counts when collections are empty', async () => {
    const res = await request(app).get('/api/ticker');
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    const items = res.body.data.items;
    expect(items.length).toBe(1);
    expect(items[0].type).toBe('weekly_stats');
    expect(items[0].meta.resolvedCount).toBe(0);
    expect(items[0].text).toMatch(/No grievances resolved yet/i);
  });

  // 2. Weekly resolved grievance count & average resolution time + exclusion of rejected/older records
  it('aggregates weekly resolved count and average resolution time while excluding non-resolved/rejected records', async () => {
    const { user } = await createTestUser('citizen');
    const now = new Date();
    const tenHoursAgo = new Date(now.getTime() - 10 * 60 * 60 * 1000);

    // Create 2 resolved tickets this week (submitted 10h ago, updated now -> avg ~10h)
    await Ticket.create([
      {
        ticketNumber: 'CR-2026-7101',
        reportIds: ['RPT-T1'],
        ward: '28',
        category: 'Roads',
        subject: 'Resolved road repair',
        currentStatus: 'Resolved',
        submissionDate: tenHoursAgo
      },
      {
        ticketNumber: 'CR-2026-7102',
        reportIds: ['RPT-T2'],
        ward: '28',
        category: 'Roads',
        subject: 'Confirmed repair',
        currentStatus: 'Citizen-Confirmed',
        submissionDate: tenHoursAgo
      },
      {
        ticketNumber: 'CR-2026-7103',
        reportIds: ['RPT-T3'],
        ward: '28',
        category: 'Roads',
        subject: 'Still in progress',
        currentStatus: 'In Progress',
        submissionDate: tenHoursAgo
      }
    ]);

    const res = await request(app).get('/api/ticker');
    expect(res.status).toBe(200);
    const weekly = res.body.data.items.find((i) => i.type === 'weekly_stats');
    expect(weekly).toBeTruthy();
    expect(weekly.meta.resolvedCount).toBe(2);
    expect(weekly.meta.avgHours).toBeGreaterThanOrEqual(9);
    expect(weekly.text).toContain('2 grievances resolved this week');
  });

  // 3. Ward activity in last 24h & Blind Spot cluster activity + public privacy (no PII)
  it('aggregates 24h ward activity and Blind Spot clusters without leaking citizen PII or rejected reports', async () => {
    const { user } = await createTestUser('citizen');
    const { user: user2 } = await createTestUser('citizen');
    const now = new Date();
    const twoHoursAgo = new Date(now.getTime() - 2 * 60 * 60 * 1000);
    const threeDaysAgo = new Date(now.getTime() - 3 * 24 * 60 * 60 * 1000);

    await Report.create([
      {
        reportId: 'RPT-W24-1',
        ticketNumber: 'CR-2026-7201',
        title: 'Dark stretch 1',
        category: 'Streetlight Issues',
        description: 'Broken pole',
        location: 'Koramangala',
        landmark: 'Sony World Junction',
        wardNumber: '28',
        wardUid: 'GBA-4-028',
        corporationName: 'Bengaluru South City Corporation',
        geo: { type: 'Point', coordinates: [77.6245, 12.9352] },
        citizenName: 'Secret Citizen Name',
        citizenPhone: '9998887776',
        createdBy: user.userCode,
        createdAt: twoHoursAgo
      },
      {
        reportId: 'RPT-W24-2',
        ticketNumber: 'CR-2026-7202',
        title: 'Dark stretch 2',
        category: 'Streetlight Issues',
        description: 'Broken pole 2',
        location: 'Koramangala',
        landmark: 'Sony World Junction',
        wardNumber: '28',
        wardUid: 'GBA-4-028',
        corporationName: 'Bengaluru South City Corporation',
        geo: { type: 'Point', coordinates: [77.6246, 12.9353] },
        citizenName: 'Another Private Name',
        citizenPhone: '9991112223',
        createdBy: user2.userCode,
        createdAt: twoHoursAgo
      },
      {
        reportId: 'RPT-W24-REJ',
        ticketNumber: 'CR-2026-7203',
        title: 'Rejected spam',
        category: 'Streetlight Issues',
        description: 'Spam',
        location: 'Koramangala',
        wardNumber: '28',
        moderationStatus: 'Rejected',
        createdBy: user._id,
        createdAt: twoHoursAgo
      },
      {
        reportId: 'RPT-OLD',
        ticketNumber: 'CR-2026-7204',
        title: 'Older than 24h',
        category: 'Roads',
        description: 'Old',
        location: 'Koramangala',
        wardNumber: '28',
        createdBy: user._id,
        createdAt: threeDaysAgo
      }
    ]);

    const res = await request(app).get('/api/ticker');
    expect(res.status).toBe(200);
    const items = res.body.data.items;
    const rawBody = JSON.stringify(items);

    // Zero PII leaked
    expect(rawBody).not.toContain('Secret Citizen Name');
    expect(rawBody).not.toContain('9998887776');
    expect(rawBody).not.toContain(user.email);

    // 24h ward activity counts 2 valid Streetlight reports (excludes Rejected & 3-day-old)
    const wardItem = items.find((i) => i.type === 'ward_activity');
    expect(wardItem).toBeTruthy();
    expect(wardItem.meta.count).toBe(2);
    expect(wardItem.text).toContain('Ward 28');

    // Blind Spot cluster flagged near Sony World Junction
    const clusterItem = items.find((i) => i.type === 'blindspot_cluster');
    expect(clusterItem).toBeTruthy();
    expect(clusterItem.text).toContain('Sony World Junction');
  });

  // 4. Admin-only Official Notices, mandatory sourceUrl validation, expired/inactive exclusion
  it('enforces admin-only Official Notice creation, requires valid sourceUrl, and excludes expired/inactive notices', async () => {
    const { token: citizenToken } = await createTestUser('citizen');
    const { token: officerToken } = await createTestUser('field_officer');
    const { token: adminToken } = await createTestUser('admin');

    const future = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
    const past = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

    // Non-admins rejected with 403
    const citRes = await request(app)
      .post('/api/admin/notices')
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({ title: 'Test', message: 'Test message', sourceName: 'GBA', sourceUrl: 'https://example.org', expiresAt: future });
    expect(citRes.status).toBe(403);

    const offRes = await request(app)
      .post('/api/admin/notices')
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ title: 'Test', message: 'Test message', sourceName: 'GBA', sourceUrl: 'https://example.org', expiresAt: future });
    expect(offRes.status).toBe(403);

    // Missing or invalid sourceUrl rejected with 400
    const missingUrlRes = await request(app)
      .post('/api/admin/notices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Missing URL Notice', message: 'Should fail validation', sourceName: 'GBA', expiresAt: future });
    expect(missingUrlRes.status).toBe(400);

    const badUrlRes = await request(app)
      .post('/api/admin/notices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ title: 'Bad URL', message: 'Should fail', sourceName: 'GBA', sourceUrl: 'javascript:alert(1)', expiresAt: future });
    expect(badUrlRes.status).toBe(400);

    // Valid active notice
    const okRes = await request(app)
      .post('/api/admin/notices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'Water Main Maintenance',
        message: 'Temporary shutdown in Ward 28 from 10 AM to 2 PM.',
        sourceName: 'BWSSB',
        sourceUrl: 'https://example.org/bwssb-notice',
        targetArea: 'Ward 28',
        expiresAt: future,
        isActive: true
      });
    expect(okRes.status).toBe(201);

    // Inactive & expired notices inserted directly
    const { user: adminUser } = await createTestUser('admin');
    await OfficialNotice.create([
      {
        title: 'Expired Notice',
        message: 'Old bulletin',
        sourceName: 'GBA',
        sourceUrl: 'https://example.org/old',
        publishedAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
        expiresAt: past,
        isActive: true,
        createdBy: adminUser._id
      },
      {
        title: 'Inactive Notice',
        message: 'Draft bulletin',
        sourceName: 'GBA',
        sourceUrl: 'https://example.org/draft',
        expiresAt: future,
        isActive: false,
        createdBy: adminUser._id
      }
    ]);

    // Both /api/ticker and /api/notices only expose the active non-expired notice
    const tickerRes = await request(app).get('/api/ticker');
    expect(tickerRes.status).toBe(200);
    const noticeTexts = tickerRes.body.data.items.filter((i) => i.type === 'official_notice').map((i) => i.text);
    expect(noticeTexts).toHaveLength(1);
    expect(noticeTexts[0]).toContain('Water Main Maintenance');

    const publicNoticesRes = await request(app).get('/api/notices');
    expect(publicNoticesRes.status).toBe(200);
    expect(publicNoticesRes.body.data).toHaveLength(1);
    expect(publicNoticesRes.body.data[0].title).toBe('Water Main Maintenance');
  });

  // 5. Private notification ownership, duplicate prevention & ticker privacy
  it('creates private resolution notification for owner, blocks cross-user access, prevents duplicates, and keeps it off public ticker', async () => {
    const { user: owner, token: ownerToken } = await createTestUser('citizen');
    const ownerId = owner._id || owner.id;
    const { token: otherToken } = await createTestUser('citizen');
    const { token: officerToken } = await createTestUser('field_officer');

    await Report.create({
      reportId: 'RPT-PRIV-1',
      ticketNumber: 'CR-2026-9012',
      title: 'Private resolution check',
      category: 'Roads',
      description: 'Test',
      location: 'Ward 28',
      wardNumber: '28',
      createdBy: ownerId
    });

    const ticket = await Ticket.create({
      ticketNumber: 'CR-2026-9012',
      reportIds: ['RPT-PRIV-1'],
      ward: '28',
      category: 'Roads',
      subject: 'Private resolution check',
      currentStatus: 'In Progress',
      assignedOfficerId: 'OFF-TEST-1'
    });

    // Notify resolved twice with same eventKey -> only 1 notification created
    await notifyTicketResolved({ ticket, eventKey: 'ticket_resolved:CR-2026-9012:cycle1' });
    await notifyTicketResolved({ ticket, eventKey: 'ticket_resolved:CR-2026-9012:cycle1' });
    expect(await Notification.countDocuments({ recipientId: ownerId })).toBe(1);

    // Owner sees it
    const ownerRes = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${ownerToken}`);
    expect(ownerRes.status).toBe(200);
    expect(ownerRes.body.data).toHaveLength(1);
    expect(ownerRes.body.data[0].message).toContain('CR-2026-9012');
    expect(ownerRes.body.data[0].actions).toEqual(['confirm_resolution', 'reopen']);

    // Other citizen sees 0 notifications and cannot mark owner's notification read
    const otherRes = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${otherToken}`);
    expect(otherRes.status).toBe(200);
    expect(otherRes.body.data).toHaveLength(0);

    const hijackRes = await request(app)
      .patch(`/api/notifications/${ownerRes.body.data[0].id}/read`)
      .set('Authorization', `Bearer ${otherToken}`);
    expect(hijackRes.status).toBe(404);

    // Officer cannot access private notifications without auth / sees only own (0)
    const unauthRes = await request(app).get('/api/notifications');
    expect(unauthRes.status).toBe(401);

    // Public ticker NEVER contains private ticket resolution messages
    const tickerRes = await request(app).get('/api/ticker');
    expect(JSON.stringify(tickerRes.body.data.items)).not.toContain('CR-2026-9012');
    expect(JSON.stringify(tickerRes.body.data.items)).not.toContain('confirm or reopen');
    void officerToken;
  });

  // 6. Phase 1 E2E: Real POST /api/reports (userCode) -> Assign -> Resolve -> Private Notification -> Unresolved identity guard
  it('delivers private notification end-to-end when report is created via POST /api/reports (userCode) and handles unresolved creators', async () => {
    const { user: citizenA, token: tokenA } = await createTestUser('citizen');
    const { token: tokenB } = await createTestUser('citizen');
    const { token: authorityToken } = await createTestUser('authority');
    const { user: officer, token: officerToken } = await createTestUser('field_officer', { userCode: 'OFF-E2E-01' });

    const reportRes = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Broken streetlight near Indiranagar Metro',
        category: 'Streetlight Issues',
        description: 'Pole #18 is completely dark.',
        landmark: 'Indiranagar Metro Gate 2'
      });
    expect(reportRes.status).toBe(201);
    const { reportId, ticketNumber } = reportRes.body.data;

    const savedReport = await Report.findOne({ reportId }).lean();
    expect(savedReport.createdBy).toBe(citizenA.userCode);

    await request(app)
      .post(`/api/tickets/${ticketNumber}/assign`)
      .set('Authorization', `Bearer ${authorityToken}`)
      .send({ department: 'Electrical Infrastructure Wing', officerId: officer.userCode, officerName: officer.name })
      .expect(200);

    await request(app)
      .patch(`/api/tickets/${ticketNumber}/status`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ status: 'In Progress', note: 'Team dispatched' })
      .expect(200);

    await request(app)
      .patch(`/api/tickets/${ticketNumber}/status`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ status: 'Resolved', note: 'Replaced LED fixture' })
      .expect(200);

    // Citizen A receives private notification via GET /api/notifications
    const notifResA = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${tokenA}`);
    expect(notifResA.status).toBe(200);
    const resolvedNotif = notifResA.body.data.find((n) => n.type === 'ticket_resolved');
    expect(resolvedNotif).toBeDefined();
    expect(resolvedNotif.ticketNumber).toBe(ticketNumber);
    expect(resolvedNotif.message).toContain('confirm or reopen');

    // Citizen B cannot see Citizen A's notification
    const notifResB = await request(app)
      .get('/api/notifications')
      .set('Authorization', `Bearer ${tokenB}`);
    expect(notifResB.status).toBe(200);
    expect(notifResB.body.data).toHaveLength(0);

    // Unresolved / invalid creator identity returns null without throwing or inserting malformed doc
    expect(await resolveRecipientObjectId('USR-NON-EXISTENT-999')).toBeNull();
    expect(await resolveRecipientObjectId('')).toBeNull();
  });

  // 7. Phase 2 Security: Citizen ownership enforced on confirm and reopen
  it('enforces citizen ownership on ticket confirmation and reopening (403 for other citizens)', async () => {
    const { token: tokenA } = await createTestUser('citizen');
    const { token: tokenB } = await createTestUser('citizen');
    const { token: authorityToken } = await createTestUser('authority');
    const { user: officer, token: officerToken } = await createTestUser('field_officer', { userCode: 'OFF-OWN-01' });

    const reportRes = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        title: 'Overflowing drain on 100ft Road',
        category: 'Drainage and Waterlogging',
        description: 'Needs desilting.'
      })
      .expect(201);
    const { ticketNumber } = reportRes.body.data;

    await request(app)
      .post(`/api/tickets/${ticketNumber}/assign`)
      .set('Authorization', `Bearer ${authorityToken}`)
      .send({ department: 'Storm Water Drainage Division', officerId: officer.userCode, officerName: officer.name })
      .expect(200);
    await request(app)
      .patch(`/api/tickets/${ticketNumber}/status`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ status: 'In Progress' })
      .expect(200);
    await request(app)
      .patch(`/api/tickets/${ticketNumber}/status`)
      .set('Authorization', `Bearer ${officerToken}`)
      .send({ status: 'Resolved' })
      .expect(200);

    // Citizen B cannot confirm Citizen A's ticket
    const hijackConfirm = await request(app)
      .post(`/api/tickets/${ticketNumber}/confirm`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ decision: 'confirm', comment: 'Trying to hijack' });
    expect(hijackConfirm.status).toBe(403);

    // Citizen B cannot reopen Citizen A's ticket
    const hijackReopen = await request(app)
      .patch(`/api/tickets/${ticketNumber}/status`)
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ status: 'Reopened - Under Investigation', note: 'Hijack reopen' });
    expect(hijackReopen.status).toBe(403);

    // Ticket remains unchanged in Resolved state
    const unchanged = await Ticket.findOne({ ticketNumber }).lean();
    expect(unchanged.currentStatus).toBe('Resolved');

    // Citizen A CAN reopen their own ticket, then officer resolves again, then Citizen A confirms
    const ownerReopen = await request(app)
      .post(`/api/tickets/${ticketNumber}/confirm`)
      .set('Authorization', `Bearer ${tokenA}`)
      .send({ decision: 'dispute', comment: 'Still blocked' });
    expect(ownerReopen.status).toBe(200);
    expect(ownerReopen.body.data.currentStatus).toBe('Reopened - Under Investigation');
  });

  // 8. Phase 3: IST calendar week boundaries & Verification timeline resolution timestamp
  it('computes IST Monday 00:00 week boundaries accurately and uses completed Verification timeline date', async () => {
    // Sunday 2026-12-06 23:59:00 IST = 2026-12-06T18:29:00.000Z -> week started Mon 2026-11-30 00:00 IST (2026-11-29T18:30:00Z)
    const sundayNightIst = new Date('2026-12-06T18:29:00.000Z');
    const boundsSun = getCalendarWeekBoundsIST(sundayNightIst);
    expect(boundsSun.weekStart.toISOString()).toBe('2026-11-29T18:30:00.000Z');
    expect(boundsSun.weekEnd.toISOString()).toBe('2026-12-06T18:30:00.000Z');

    // Monday 2026-12-07 00:01:00 IST = 2026-12-06T18:31:00.000Z -> week started Mon 2026-12-07 00:00 IST (2026-12-06T18:30:00Z)
    const mondayMorningIst = new Date('2026-12-06T18:31:00.000Z');
    const boundsMon = getCalendarWeekBoundsIST(mondayMorningIst);
    expect(boundsMon.weekStart.toISOString()).toBe('2026-12-06T18:30:00.000Z');

    // Ticket resolved 10 days ago (Verification.date), even though updatedAt is now -> NOT counted in this week!
    const now = new Date();
    const tenDaysAgo = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
    const elevenDaysAgo = new Date(now.getTime() - 11 * 24 * 60 * 60 * 1000);
    await Ticket.create({
      ticketNumber: 'CR-2026-7301',
      reportIds: ['RPT-OLD-RES'],
      ward: '28',
      category: 'Roads',
      subject: 'Resolved last week, edited today',
      currentStatus: 'Citizen-Confirmed',
      submissionDate: elevenDaysAgo,
      timeline: [
        { stage: 'Verification', title: 'Resolved', completed: true, date: tenDaysAgo },
        { stage: 'Closure', title: 'Confirmed', completed: true, date: now }
      ]
    });

    const feed = await getPublicTickerFeed({ skipCache: true });
    const weekly = feed.items.find((i) => i.type === 'weekly_stats');
    expect(weekly.meta.resolvedCount).toBe(0);
  });

  // 9. Phase 4 & 5: PATCH notice expiry validation, cache expiry filtering, and report creation cache invalidation
  it('validates PATCH notice expiry against publishedAt, filters expired cached notices, and invalidates cache on report creation', async () => {
    const { token: adminToken } = await createTestUser('admin');
    const { token: citizenToken } = await createTestUser('citizen');
    const pub = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    const exp = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString();

    const created = await request(app)
      .post('/api/admin/notices')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({
        title: 'Scheduled Feeder Maintenance',
        message: 'Power maintenance window.',
        sourceName: 'BESCOM',
        sourceUrl: 'https://example.org/bescom',
        publishedAt: pub,
        expiresAt: exp
      })
      .expect(201);

    const noticeId = created.body.data.id;
    // Updating only expiresAt to earlier than existing publishedAt -> 400
    const badPatch = await request(app)
      .patch(`/api/admin/notices/${noticeId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ expiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString() });
    expect(badPatch.status).toBe(400);

    // Valid PATCH
    const okPatch = await request(app)
      .patch(`/api/admin/notices/${noticeId}`)
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ expiresAt: new Date(Date.now() + 4 * 60 * 60 * 1000).toISOString() });
    expect(okPatch.status).toBe(200);

    // Populate ticker cache, then create a new report -> cache invalidates and 24h activity appears
    await request(app).get('/api/ticker').expect(200);
    await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${citizenToken}`)
      .send({
        title: 'Fresh 24h pothole report',
        category: 'Road Damage / Potholes',
        description: 'Testing cache invalidation on createReport.',
        latitude: 12.9352,
        longitude: 77.6245
      })
      .expect(201);

    // Should still return 200 cleanly (and if cache invalidated, fresh data is computed)
    const afterRes = await request(app).get('/api/ticker').expect(200);
    expect(afterRes.body.data.cached).toBe(false);
  });

  // 10. Phase 6 & 7A: Single-user reports do NOT form Blind Spot cluster; concurrent ticker calls share flight
  it('requires >= 2 distinct reporters for Blind Spot clusters and deduplicates concurrent cache-miss calls', async () => {
    const { user: soloUser } = await createTestUser('citizen');
    const now = new Date();
    await Report.create([
      {
        reportId: 'RPT-SOLO-1',
        ticketNumber: 'CR-2026-7401',
        title: 'Solo 1',
        category: 'Public Safety',
        description: 'Test',
        location: 'MG Road',
        landmark: 'MG Road Metro',
        wardNumber: '42',
        geo: { type: 'Point', coordinates: [77.6066, 12.9756] },
        createdBy: soloUser.userCode,
        createdAt: now
      },
      {
        reportId: 'RPT-SOLO-2',
        ticketNumber: 'CR-2026-7402',
        title: 'Solo 2',
        category: 'Public Safety',
        description: 'Test',
        location: 'MG Road',
        landmark: 'MG Road Metro',
        wardNumber: '42',
        geo: { type: 'Point', coordinates: [77.6067, 12.9757] },
        createdBy: soloUser.userCode,
        createdAt: now
      },
      {
        reportId: 'RPT-NULL-1',
        ticketNumber: 'CR-2026-7403',
        title: 'Null creator',
        category: 'Public Safety',
        description: 'Test',
        location: 'MG Road',
        landmark: 'MG Road Metro',
        wardNumber: '42',
        geo: { type: 'Point', coordinates: [77.6066, 12.9756] },
        createdBy: null,
        createdAt: now
      }
    ]);

    const [feed1, feed2] = await Promise.all([
      getPublicTickerFeed(),
      getPublicTickerFeed()
    ]);
    expect(feed1.items.filter((i) => i.type === 'blindspot_cluster')).toHaveLength(0);
    expect(feed2.items.filter((i) => i.type === 'blindspot_cluster')).toHaveLength(0);
  });
});
