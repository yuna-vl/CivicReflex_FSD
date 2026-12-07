/**
 * src/modules/notifications/email.service.js
 *
 * Purpose:
 * Configurable transactional email delivery abstraction.
 * - Never sends real emails when EMAIL_NOTIFICATIONS_ENABLED !== 'true' or EMAIL_PROVIDER === 'disabled'.
 * - Never sends to seed users, suspended accounts, or users with disabled email preferences.
 * - Supports transport injection (setEmailTransport) for isolated Jest testing.
 */

const env = require('../../config/env');
const Settings = require('../settings/settings.model');
const logger = require('../../config/logger');
const { renderEmailTemplate } = require('./emailTemplates');

let customTransport = null;

/**
 * Allows tests or custom providers to inject a transport handler ({ to, subject, text, html }).
 */
const setEmailTransport = (transportFn) => {
  customTransport = transportFn;
};

const isValidEmail = (email) =>
  typeof email === 'string' && /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,10}$/.test(email.trim());

/**
 * Checks global settings, feature flags, and per-user preferences before sending.
 */
const checkEmailEligibility = async ({ user, categoryKey = 'ticketUpdates' }) => {
  if (!env.emailNotificationsEnabled) {
    return { eligible: false, reason: 'email_flag_disabled' };
  }
  if (!user) {
    return { eligible: false, reason: 'missing_user' };
  }
  if (user.isSeed) {
    return { eligible: false, reason: 'seed_user_excluded' };
  }
  if (user.accountStatus === 'Suspended') {
    return { eligible: false, reason: 'user_suspended' };
  }
  if (!isValidEmail(user.email)) {
    return { eligible: false, reason: 'invalid_email' };
  }

  const prefs = user.notificationPreferences || {};
  if (prefs.email === false) {
    return { eligible: false, reason: 'user_email_disabled' };
  }
  if (prefs.categories && prefs.categories[categoryKey] === false) {
    return { eligible: false, reason: `category_${categoryKey}_disabled` };
  }

  const settings = await Settings.findOne().lean();
  if (settings && settings.enableEmailAlerts === false) {
    return { eligible: false, reason: 'global_settings_disabled' };
  }

  return { eligible: true, reason: null };
};

/**
 * Sends a templated email via the configured transport (or injected mock transport).
 * Throws on transient/provider errors so BullMQ retries with exponential backoff.
 */
const sendTemplatedEmail = async ({ user, eventType, categoryKey = 'ticketUpdates', data = {} }) => {
  const eligibility = await checkEmailEligibility({ user, categoryKey });
  if (!eligibility.eligible) {
    return { status: 'skipped', reason: eligibility.reason };
  }

  const rendered = renderEmailTemplate({
    eventType,
    language: user.preferredLanguage || 'en',
    data
  });

  const message = {
    from: `${env.emailFromName} <${env.emailFromAddress}>`,
    to: user.email,
    subject: rendered.subject,
    text: rendered.text,
    html: rendered.html
  };

  if (customTransport) {
    await customTransport(message);
    return { status: 'sent', provider: 'custom' };
  }

  if (env.emailProvider === 'disabled' || env.nodeEnv === 'test') {
    return { status: 'skipped', reason: 'provider_disabled_or_test' };
  }

  if (env.emailProvider === 'smtp') {
    if (!env.smtpHost || !env.smtpUser || !env.smtpPass) {
      throw new Error('SMTP provider configured without complete credentials');
    }
    // Optional dynamic require so nodemailer is only needed when SMTP is enabled
    // eslint-disable-next-line global-require
    const nodemailer = require('nodemailer');
    const transporter = nodemailer.createTransport({
      host: env.smtpHost,
      port: env.smtpPort,
      secure: env.smtpSecure,
      auth: {
        user: env.smtpUser,
        pass: env.smtpPass
      }
    });
    await transporter.sendMail(message);
    logger.info({ eventType, to: user.userCode }, '[Email] Sent via SMTP');
    return { status: 'sent', provider: 'smtp' };
  }

  throw new Error(`Unsupported EMAIL_PROVIDER '${env.emailProvider}'`);
};

module.exports = {
  setEmailTransport,
  checkEmailEligibility,
  sendTemplatedEmail
};
