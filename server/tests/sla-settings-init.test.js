/**
 * tests/sla-settings-init.test.js
 *
 * Area C — SLA Settings Initialization & Startup Sequencing Suite:
 * - Persisted non-seed settings load on startup without requiring admin UI visit
 * - Seed defaults never overwrite admin-configured values
 * - Missing settings document initializes cleanly
 * - Invalid settings or MongoDB unavailability enter explicit degraded state (never silent hardcoded fallback)
 * - Admin settings updates reflect immediately in subsequent SLA calculations & sweeps
 * - Worker startup defers SLA worker & scheduler until settings initialize, then recovers automatically
 */

const mongoose = require('mongoose');
const { app, request, createTestUser } = require('./helpers');
const Settings = require('../src/modules/settings/settings.model');
const Category = require('../src/modules/categories/category.model');
const Ticket = require('../src/modules/tickets/ticket.model');
const {
  initializeSlaSettings,
  getEffectiveSlaSettings,
  getSlaSettingsStatus,
  resetSlaSettingsStateForTest,
  setDbConnectedCheckForTest
} = require('../src/modules/settings/settings.service');
const { computeInitialSlaFields } = require('../src/modules/sla/sla.service');
const { getSlaHours } = require('../src/constants/sla');
const { ensureSlaWorkerAndScheduler } = require('../worker');

describe('Area C — SLA Settings Initialization & Startup Sequencing', () => {
  let admin;
  let citizen;

  beforeEach(async () => {
    resetSlaSettingsStateForTest();
    await Promise.all([Settings.init(), Category.init(), Ticket.init()]);
    admin = await createTestUser('admin');
    citizen = await createTestUser('citizen');
  });

  test('1. Existing persisted settings load at startup and override hardcoded defaults', async () => {
    await Settings.create({
      highSlaHours: 10,
      mediumSlaHours: 20,
      lowSlaHours: 60,
      autoEscalationDays: 5,
      isSeed: false
    });

    const initRes = await initializeSlaSettings();
    expect(initRes.ok).toBe(true);
    expect(initRes.settings).toEqual({
      highSlaHours: 10,
      mediumSlaHours: 20,
      lowSlaHours: 60,
      autoEscalationDays: 5
    });

    // Cached SLA helpers also reflect initialized values immediately
    expect(getSlaHours('High')).toBe(10);
    expect(getSlaHours('Medium')).toBe(20);
    expect(getSlaHours('Low')).toBe(60);

    const status = getSlaSettingsStatus();
    expect(status.initialized).toBe(true);
    expect(status.degraded).toBe(false);
  });

  test('2. Authoritative non-seed settings are never overwritten by seed defaults', async () => {
    await Settings.create({
      highSlaHours: 24,
      mediumSlaHours: 48,
      lowSlaHours: 120,
      autoEscalationDays: 3,
      isSeed: true
    });
    await Settings.create({
      highSlaHours: 12,
      mediumSlaHours: 36,
      lowSlaHours: 72,
      autoEscalationDays: 2,
      isSeed: false
    });

    const initRes = await initializeSlaSettings();
    expect(initRes.ok).toBe(true);
    expect(initRes.settings.highSlaHours).toBe(12);
    expect(initRes.settings.mediumSlaHours).toBe(36);
    expect(initRes.settings.lowSlaHours).toBe(72);
  });

  test('3. Missing settings document creates a validated default Settings document cleanly', async () => {
    expect(await Settings.countDocuments()).toBe(0);
    const initRes = await initializeSlaSettings({ createIfMissing: true });
    expect(initRes.ok).toBe(true);
    expect(initRes.state.source).toBe('created_default');
    expect(await Settings.countDocuments()).toBe(1);
  });

  test('4. Invalid settings in DB mark degraded state, refuse silent fallback, and surface on /health', async () => {
    // Insert invalid document bypassing Mongoose validation
    await Settings.collection.insertOne({
      highSlaHours: -5,
      mediumSlaHours: 48,
      lowSlaHours: 120,
      autoEscalationDays: 3,
      isSeed: false
    });

    const initRes = await initializeSlaSettings();
    expect(initRes.ok).toBe(false);
    expect(initRes.state.degraded).toBe(true);
    expect(initRes.state.initialized).toBe(false);

    await expect(getEffectiveSlaSettings()).rejects.toThrow(/Invalid SLA settings/);

    const healthRes = await request(app).get('/health');
    expect(healthRes.status).toBe(200);
    expect(healthRes.body.data.status).toBe('degraded');
    expect(healthRes.body.data.slaSettings.degraded).toBe(true);
  });

  test('5. MongoDB unavailability marks degraded state, refuses hardcoded fallback, and recovers when DB returns', async () => {
    setDbConnectedCheckForTest(() => false);

    const initRes = await initializeSlaSettings();
    expect(initRes.ok).toBe(false);
    expect(initRes.state.degraded).toBe(true);
    await expect(getEffectiveSlaSettings()).rejects.toThrow(/MongoDB is unavailable/);

    // Restore connectivity -> recovery succeeds
    setDbConnectedCheckForTest(null);
    await Settings.create({ highSlaHours: 16, mediumSlaHours: 32, lowSlaHours: 64, autoEscalationDays: 4 });
    const recovered = await initializeSlaSettings();
    expect(recovered.ok).toBe(true);
    expect(recovered.settings.highSlaHours).toBe(16);
    expect(getSlaSettingsStatus().degraded).toBe(false);
  });

  test('6. Admin settings update validates bounds and reflects immediately in subsequent SLA calculations', async () => {
    await Settings.create({ highSlaHours: 24, mediumSlaHours: 48, lowSlaHours: 120, autoEscalationDays: 3 });
    await Category.findOneAndUpdate(
      { name: 'Streetlights' },
      { $setOnInsert: { name: 'Streetlights', department: 'Electrical', defaultSeverity: 'High', isActive: true } },
      { upsert: true }
    );

    // Invalid update rejected with 400
    await request(app)
      .put('/api/admin/settings')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ highSlaHours: 0 })
      .expect(400);

    // Valid update persisted
    const updateRes = await request(app)
      .put('/api/admin/settings')
      .set('Authorization', `Bearer ${admin.token}`)
      .send({ highSlaHours: 8, mediumSlaHours: 18, lowSlaHours: 72, autoEscalationDays: 2 });
    expect(updateRes.status).toBe(200);

    // Subsequent report creation uses 8h High SLA immediately without restart
    const reportRes = await request(app)
      .post('/api/reports')
      .set('Authorization', `Bearer ${citizen.token}`)
      .send({
        title: 'Dark junction',
        category: 'Streetlights',
        description: 'Streetlight completely out',
        location: 'MG Road',
        ward: 'Ward 1',
        severity: 'High'
      });
    expect(reportRes.status).toBe(201);

    const ticket = await Ticket.findOne({ ticketNumber: reportRes.body.data.ticketNumber }).lean();
    expect(ticket.slaDurationHours).toBe(8);

    const computed = computeInitialSlaFields('Medium', new Date('2026-12-06T00:00:00Z'), await getEffectiveSlaSettings());
    expect(computed.slaDurationHours).toBe(18);
  });

  test('7. Worker startup defers SLA worker & scheduler when initialization fails and recovers on retry', async () => {
    setDbConnectedCheckForTest(() => false);
    const firstAttempt = await ensureSlaWorkerAndScheduler();
    expect(firstAttempt).toBe(false);
    expect(getSlaSettingsStatus().degraded).toBe(true);

    // Note: restore DB connectivity; worker.js will now initialize settings cleanly
    setDbConnectedCheckForTest(null);
    await Settings.create({ highSlaHours: 14, mediumSlaHours: 28, lowSlaHours: 84, autoEscalationDays: 3 });

    // Avoid spawning real BullMQ Worker threads in unit test by spying on slaWorker
    const slaWorkerMod = require('../src/workers/slaWorker');
    jest.spyOn(slaWorkerMod, 'createSlaWorker').mockReturnValue({ name: 'sla', close: jest.fn() });
    jest.spyOn(slaWorkerMod, 'registerSlaScheduler').mockResolvedValue(null);

    const recoveredAttempt = await ensureSlaWorkerAndScheduler();
    expect(recoveredAttempt).toBe(true);
    expect(getSlaSettingsStatus().initialized).toBe(true);
    expect(getSlaSettingsStatus().degraded).toBe(false);
  });
});
