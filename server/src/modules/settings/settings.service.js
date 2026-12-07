/**
 * src/modules/settings/settings.service.js
 *
 * Authoritative SLA & operational settings initialization and validation.
 * - Loads persisted Settings from MongoDB at startup (never overwrites admin values with seed defaults).
 * - Validates SLA thresholds explicitly; refuses silent hardcoded fallbacks on invalid/unavailable DB.
 * - Exposes health/degraded state and supports automatic recovery when MongoDB reconnects.
 */

const mongoose = require('mongoose');
const Settings = require('./settings.model');
const { setCachedSlaHours } = require('../../constants/sla');
const logger = require('../../config/logger');

let slaInitState = {
  initialized: false,
  degraded: false,
  error: null,
  source: null,
  lastCheckedAt: null,
  settings: null
};

let dbConnectedCheck = () => mongoose.connection.readyState === 1;

const setDbConnectedCheckForTest = (fn) => {
  dbConnectedCheck = typeof fn === 'function' ? fn : () => mongoose.connection.readyState === 1;
};

const validateSlaSettings = (doc) => {
  if (!doc || typeof doc !== 'object') {
    return { valid: false, error: 'Settings document is missing or invalid' };
  }

  const high = Number(doc.highSlaHours);
  const medium = Number(doc.mediumSlaHours);
  const low = Number(doc.lowSlaHours);
  const escalationDays = Number(doc.autoEscalationDays);

  if (!Number.isFinite(high) || high <= 0 || high > 8760) {
    return { valid: false, error: `Invalid highSlaHours: ${doc.highSlaHours} (must be between 1 and 8760)` };
  }
  if (!Number.isFinite(medium) || medium <= 0 || medium > 8760) {
    return { valid: false, error: `Invalid mediumSlaHours: ${doc.mediumSlaHours} (must be between 1 and 8760)` };
  }
  if (!Number.isFinite(low) || low <= 0 || low > 8760) {
    return { valid: false, error: `Invalid lowSlaHours: ${doc.lowSlaHours} (must be between 1 and 8760)` };
  }
  if (!Number.isFinite(escalationDays) || escalationDays < 0 || escalationDays > 365) {
    return { valid: false, error: `Invalid autoEscalationDays: ${doc.autoEscalationDays} (must be between 0 and 365)` };
  }

  return {
    valid: true,
    settings: {
      highSlaHours: high,
      mediumSlaHours: medium,
      lowSlaHours: low,
      autoEscalationDays: escalationDays
    }
  };
};

const findAuthoritativeSettingsDoc = () => {
  return Settings.findOne().sort({ isSeed: 1, updatedAt: -1 }).lean();
};

const markDegraded = (errorMsg) => {
  slaInitState = {
    initialized: false,
    degraded: true,
    error: errorMsg,
    source: null,
    lastCheckedAt: new Date().toISOString(),
    settings: null
  };
};

/**
 * Loads and validates persisted SLA settings from MongoDB during server/worker startup.
 * Creates a default Settings document ONLY if none exists; never overwrites existing values.
 */
const initializeSlaSettings = async ({ createIfMissing = true } = {}) => {
  if (!dbConnectedCheck()) {
    const msg = 'MongoDB is not connected; SLA settings initialization deferred';
    markDegraded(msg);
    logger.error({ readyState: mongoose.connection.readyState }, `[SLA Settings] ${msg}`);
    return { ok: false, error: msg, state: getSlaSettingsStatus() };
  }

  try {
    let doc = await findAuthoritativeSettingsDoc();
    let source = 'mongodb';

    if (!doc) {
      if (!createIfMissing) {
        const msg = 'No Settings document found in MongoDB';
        markDegraded(msg);
        logger.error(`[SLA Settings] ${msg}`);
        return { ok: false, error: msg, state: getSlaSettingsStatus() };
      }

      const created = await new Settings({
        highSlaHours: 24,
        mediumSlaHours: 48,
        lowSlaHours: 120,
        autoEscalationDays: 3,
        isSeed: false
      }).save();
      doc = created.toObject();
      source = 'created_default';
      logger.info('[SLA Settings] No Settings document existed — initialized default operational Settings in MongoDB');
    }

    const validation = validateSlaSettings(doc);
    if (!validation.valid) {
      markDegraded(validation.error);
      logger.error({ error: validation.error }, '[SLA Settings] Invalid SLA configuration in MongoDB');
      return { ok: false, error: validation.error, state: getSlaSettingsStatus() };
    }

    setCachedSlaHours(validation.settings);
    slaInitState = {
      initialized: true,
      degraded: false,
      error: null,
      source,
      lastCheckedAt: new Date().toISOString(),
      settings: validation.settings
    };

    logger.info(
      { ...validation.settings, source },
      '[SLA Settings] Loaded and validated SLA configuration from MongoDB'
    );

    return { ok: true, settings: validation.settings, state: getSlaSettingsStatus() };
  } catch (err) {
    markDegraded(err.message || 'Failed to load SLA settings from MongoDB');
    logger.error({ err }, '[SLA Settings] Initialization failed due to database error');
    return { ok: false, error: err.message, state: getSlaSettingsStatus() };
  }
};

/**
 * Always reads the latest authoritative validated SLA settings from MongoDB
 * so stale in-memory cache never overrides administrator updates.
 * Refuses silent hardcoded fallbacks if MongoDB is unavailable or settings are invalid.
 */
const getEffectiveSlaSettings = async ({ allowCreate = true } = {}) => {
  if (!dbConnectedCheck()) {
    const msg = 'Cannot load SLA settings: MongoDB is unavailable';
    markDegraded(msg);
    throw new Error(msg);
  }

  let doc;
  try {
    doc = await findAuthoritativeSettingsDoc();
  } catch (err) {
    markDegraded(err.message || 'Failed to query SLA settings');
    throw err;
  }

  if (!doc) {
    if (!allowCreate) {
      const msg = 'SLA settings document missing in MongoDB';
      markDegraded(msg);
      throw new Error(msg);
    }
    const initRes = await initializeSlaSettings({ createIfMissing: true });
    if (!initRes.ok) {
      throw new Error(initRes.error || 'Failed to initialize SLA settings');
    }
    return initRes.settings;
  }

  const validation = validateSlaSettings(doc);
  if (!validation.valid) {
    markDegraded(validation.error);
    throw new Error(`Invalid SLA settings: ${validation.error}`);
  }

  setCachedSlaHours(validation.settings);
  slaInitState = {
    initialized: true,
    degraded: false,
    error: null,
    source: 'mongodb',
    lastCheckedAt: new Date().toISOString(),
    settings: validation.settings
  };

  return validation.settings;
};

const getSlaSettingsStatus = () => ({
  initialized: slaInitState.initialized,
  degraded: slaInitState.degraded,
  error: slaInitState.error,
  source: slaInitState.source,
  lastCheckedAt: slaInitState.lastCheckedAt
});

const resetSlaSettingsStateForTest = () => {
  dbConnectedCheck = () => mongoose.connection.readyState === 1;
  slaInitState = {
    initialized: false,
    degraded: false,
    error: null,
    source: null,
    lastCheckedAt: null,
    settings: null
  };
};

module.exports = {
  validateSlaSettings,
  findAuthoritativeSettingsDoc,
  initializeSlaSettings,
  getEffectiveSlaSettings,
  getSlaSettingsStatus,
  resetSlaSettingsStateForTest,
  setDbConnectedCheckForTest
};
