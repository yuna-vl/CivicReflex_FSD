const DEFAULT_SETTINGS = {
  portalName: 'CivicReflex – Citizen Civic Services & Accountability Portal',
  municipalCorporation: 'Greater Bengaluru Authority (GBA)',
  helpline: '1533',
  portalUrl: process.env.CLIENT_URL || 'http://localhost:5173',
  highSlaHours: 24,
  mediumSlaHours: 48,
  lowSlaHours: 120,
  autoEscalationDays: 3,
  duplicateGeoRadiusMeters: 15,
  autoQuarantineSpam: true,
  aiSpamSensitivity: 'Standard',
  enableSmsAlerts: true,
  enableEmailAlerts: true,
  dailyDigestTime: '08:00 AM',
  defaultContrastMode: 'Standard Contrast',
  fontScalingDefault: 'Normal (100%)'
};

module.exports = { DEFAULT_SETTINGS };
