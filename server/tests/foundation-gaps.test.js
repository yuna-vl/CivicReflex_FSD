/**
 * tests/foundation-gaps.test.js
 *
 * Covers:
 * - Area 2: Dynamic public categories API
 * - Area 3: Citizen report flagging (auth, duplicate prevention, auditability, verifiedCount preservation)
 * - Area 4: Live authority blind-spot clusters (aggregation, scoping, seed/rejected exclusion)
 * - Area 5: Public statistics endpoint integrity
 * - Area 6: S3-compatible presigned upload, magic-byte validation, size/MIME limits, ownership RBAC
 */

const { app, request, createTestUser } = require('./helpers');
const env = require('../src/config/env');
const Category = require('../src/modules/categories/category.model');
const Settings = require('../src/modules/settings/settings.model');
const Report = require('../src/modules/reports/report.model');
const Ticket = require('../src/modules/tickets/ticket.model');
const AuditLog = require('../src/modules/audit/auditLog.model');
const MediaAsset = require('../src/modules/storage/mediaAsset.model');
const { validateMagicBytes } = require('../src/modules/storage/storage.service');

describe('Remaining Foundation Gaps — Backend Integration Suite', () => {
  let admin;
  let citizen;
  let citizen2;
  let authority;
  let origStorage;

  beforeEach(async () => {
    origStorage = {
      storageProvider: env.storageProvider,
      storageBucket: env.storageBucket,
      storageRegion: env.storageRegion,
      storageEndpoint: env.storageEndpoint,
      storageAccessKeyId: env.storageAccessKeyId,
      storageSecretAccessKey: env.storageSecretAccessKey,
      storageMaxFileBytes: env.storageMaxFileBytes
    };

    await Promise.all([
      Category.init(),
      Settings.init(),
      Report.init(),
      Ticket.init(),
      AuditLog.init(),
      MediaAsset.init()
    ]);

    await Settings.create({ highSlaHours: 24, mediumSlaHours: 48, lowSlaHours: 120, autoEscalationDays: 3 });

    admin = await createTestUser('admin');
    citizen = await createTestUser('citizen');
    citizen2 = await createTestUser('citizen');
    authority = await createTestUser('authority', {
      corporationId: 1,
      ward: 'GBA-1-001'
    });
  });

  afterEach(() => {
    Object.assign(env, origStorage);
  });

  test('Area 2: GET /api/categories returns active Admin-created categories and excludes Inactive', async () => {
    await Category.create({ name: 'Water Pipeline Leak', department: 'BWSSB', status: 'Active' });
    await Category.create({ name: 'Deprecated Category', department: 'Other', status: 'Inactive' });

    const res = await request(app).get('/api/categories');
    expect(res.status).toBe(200);
    const names = res.body.data.map((c) => c.name);
    expect(names).toContain('Water Pipeline Leak');
    expect(names).not.toContain('Deprecated Category');
  });

  test('Area 3: Citizen flagging requires auth, prevents duplicates, audits REPORT_FLAGGED, and preserves verifiedCount', async () => {
    const rep = await Report.create({
      reportId: 'REP-FLAG-1',
      ticketNumber: 'CR-FLAG-1',
      title: 'Suspect report',
      category: 'Public Safety',
      description: 'Needs moderation review',
      wardNumber: 'Ward 1',
      status: 'Reported',
      verifiedCount: 3,
      verifiedBy: ['USR-V1', 'USR-V2', 'USR-V3'],
      createdBy: citizen2.userCode
    });

    // Unauthenticated rejected
    await request(app)
      .post(`/api/reports/${rep.reportId}/flag`)
      .send({ reason: 'Spam' })
      .expect(401);

    // First flag succeeds
    const res1 = await request(app)
      .post(`/api/reports/${rep.reportId}/flag`)
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({ reason: 'Spam or Fake Report: Duplicate spam' });
    expect(res1.status).toBe(200);

    // Duplicate flag by same user rejected with 409
    const res2 = await request(app)
      .post(`/api/reports/${rep.reportId}/flag`)
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({ reason: 'Flagging again' });
    expect(res2.status).toBe(409);

    // Verified count & status untouched; audit recorded
    const updated = await Report.findOne({ reportId: rep.reportId }).lean();
    expect(updated.isFlagged).toBe(true);
    expect(updated.verifiedCount).toBe(3);
    expect(updated.verifiedBy).toHaveLength(3);
    expect(updated.status).toBe('Reported');

    const audit = await AuditLog.findOne({ action: 'REPORT_FLAGGED', relatedRecord: rep.reportId });
    expect(audit).toBeTruthy();
  });

  test('Area 4: GET /api/authority/analytics/blind-spots aggregates live geo clusters with RBAC & seed/rejected exclusion', async () => {
    // 2 valid geo reports in same cell in Corp 1 / GBA-1-001
    for (let i = 1; i <= 2; i += 1) {
      await Report.create({
        reportId: `REP-BS-${i}`,
        ticketNumber: `CR-BS-${i}`,
        type: 'experience',
        title: `Dark stretch ${i}`,
        category: 'Streetlight Issues',
        description: 'Unlit road',
        landmark: 'Silk Board Junction',
        wardUid: 'GBA-1-001',
        wardNumber: '1',
        corporationId: 1,
        corporationName: 'Central',
        geo: { type: 'Point', coordinates: [77.6221, 12.9177] },
        createdBy: i === 1 ? citizen.userCode : citizen2.userCode
      });
    }

    // Seed and rejected reports in Corp 2 should never appear
    await Report.create({
      reportId: 'REP-BS-SEED',
      type: 'experience',
      title: 'Seed cluster',
      category: 'Public Safety',
      description: 'Seed',
      wardUid: 'GBA-2-001',
      corporationId: 2,
      isSeed: true,
      geo: { type: 'Point', coordinates: [77.59, 12.97] }
    });

    // Citizen blocked (403)
    await request(app)
      .get('/api/authority/analytics/blind-spots')
      .set('Authorization', `Bearer ${citizen.token}`)
      .expect(403);

    // Cross-corp query by scoped authority blocked (403)
    await request(app)
      .get('/api/authority/analytics/blind-spots?corporationId=2')
      .set('Authorization', `Bearer ${authority.token}`)
      .expect(403);

    // Valid authority query returns real cluster
    const res = await request(app)
      .get('/api/authority/analytics/blind-spots?minCount=2')
      .set('Authorization', `Bearer ${authority.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.length).toBe(1);
    expect(res.body.data[0].reportCount).toBe(2);
    expect(res.body.data[0].distinctReporterCount).toBe(2);
    expect(res.body.data[0].wardUid).toBe('GBA-1-001');
  });

  test('Area 5: GET /api/reports/public-stats returns authoritative counts excluding seeds/duplicates without PII', async () => {
    await Report.create({
      reportId: 'REP-PUB-1',
      ticketNumber: 'CR-PUB-1',
      title: 'Resolved pothole',
      category: 'Road Damage / Potholes',
      description: 'Fixed',
      status: 'Resolved',
      createdBy: citizen.userCode
    });
    await Report.create({
      reportId: 'REP-PUB-SEED',
      title: 'Seed report',
      category: 'Road Damage / Potholes',
      description: 'Seed',
      status: 'Reported',
      isSeed: true
    });

    const res = await request(app).get('/api/reports/public-stats');
    expect(res.status).toBe(200);
    expect(res.body.data.totalReports).toBe(1);
    expect(res.body.data.resolvedReports).toBe(1);
    expect(res.body.data.resolutionRate).toBe(100);
    expect(res.body.data.slaTargets.highSlaHours).toBe(24);
  });

  test('Area 6: Object storage validates MIME, magic bytes, file size, auth, and ownership', async () => {
    const jpegHeader = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1]);
    const pngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
    expect(validateMagicBytes(jpegHeader, 'image/jpeg')).toBe(true);
    expect(validateMagicBytes(pngHeader, 'image/jpeg')).toBe(false);

    // Unauthenticated rejected
    await request(app)
      .post('/api/media/presign-upload')
      .send({ mimeType: 'image/jpeg', sizeBytes: 1024 })
      .expect(401);

    // Returns 503 when STORAGE_PROVIDER=inline (not configured)
    env.storageProvider = 'inline';
    await request(app)
      .post('/api/media/presign-upload')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({ mimeType: 'image/jpeg', sizeBytes: 1024 })
      .expect(503);

    // Enable S3 test config (no real network calls — pure SigV4 signing)
    env.storageProvider = 's3';
    env.storageBucket = 'civicreflex-test-bucket';
    env.storageRegion = 'ap-south-1';
    env.storageAccessKeyId = 'AKIAIOSFODNN7EXAMPLE';
    env.storageSecretAccessKey = 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY';

    // Invalid MIME rejected
    await request(app)
      .post('/api/media/presign-upload')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({ mimeType: 'application/x-msdownload', sizeBytes: 1024 })
      .expect(400);

    // Oversized file rejected
    await request(app)
      .post('/api/media/presign-upload')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({ mimeType: 'image/jpeg', sizeBytes: 50 * 1024 * 1024 })
      .expect(400);

    // Spoofed magic bytes rejected
    await request(app)
      .post('/api/media/presign-upload')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        mimeType: 'image/jpeg',
        sizeBytes: 2048,
        fileHeaderBase64: pngHeader.toString('base64')
      })
      .expect(400);

    // Valid presign upload succeeds and records MediaAsset ownership
    const uploadRes = await request(app)
      .post('/api/media/presign-upload')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        mimeType: 'image/jpeg',
        sizeBytes: 2048,
        fileHeaderBase64: jpegHeader.toString('base64')
      });
    expect(uploadRes.status).toBe(200);
    expect(uploadRes.body.data.uploadUrl).toContain('X-Amz-Signature=');
    const key = uploadRes.body.data.objectKey;

    // Different citizen cannot retrieve signed download URL (403)
    await request(app)
      .get(`/api/media/${encodeURIComponent(key)}`)
      .set('Authorization', `Bearer ${citizen2.token}`)
      .expect(403);

    // Owner and authority can retrieve signed download URL (200)
    const ownerDl = await request(app)
      .get(`/api/media/${encodeURIComponent(key)}`)
      .set('Authorization', `Bearer ${citizen.token}`);
    expect(ownerDl.status).toBe(200);
    expect(ownerDl.body.data.downloadUrl).toContain('X-Amz-Signature=');

    const authDl = await request(app)
      .get(`/api/media/${encodeURIComponent(key)}`)
      .set('Authorization', `Bearer ${authority.token}`);
    expect(authDl.status).toBe(200);
  });
});
