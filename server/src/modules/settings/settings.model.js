/**
 * src/modules/settings/settings.model.js
 * 
 * Purpose:
 * Singleton settings document for municipal operations, SLA targets, and dispatch parameters.
 */

const mongoose = require('mongoose');

const settingsSchema = new mongoose.Schema(
  {
    portalName: {
      type: String,
      default: 'CivicReflex'
    },
    municipalCorporation: {
      type: String,
      default: 'Greater Bengaluru Authority (GBA)'
    },
    helpline: {
      type: String,
      default: '1533'
    },
    portalUrl: {
      type: String,
      default: () => process.env.CLIENT_URL || 'http://localhost:5173'
    },
    highSlaHours: {
      type: Number,
      default: 24,
      min: [1, 'highSlaHours must be at least 1 hour'],
      max: [8760, 'highSlaHours cannot exceed 8760 hours']
    },
    mediumSlaHours: {
      type: Number,
      default: 48,
      min: [1, 'mediumSlaHours must be at least 1 hour'],
      max: [8760, 'mediumSlaHours cannot exceed 8760 hours']
    },
    lowSlaHours: {
      type: Number,
      default: 120,
      min: [1, 'lowSlaHours must be at least 1 hour'],
      max: [8760, 'lowSlaHours cannot exceed 8760 hours']
    },
    autoEscalationDays: {
      type: Number,
      default: 3,
      min: [0, 'autoEscalationDays cannot be negative'],
      max: [365, 'autoEscalationDays cannot exceed 365 days']
    },
    duplicateGeoRadiusMeters: {
      type: Number,
      default: 15
    },
    autoQuarantineSpam: {
      type: Boolean,
      default: true
    },
    aiSpamSensitivity: {
      type: String,
      default: 'Standard'
    },
    enableSmsAlerts: {
      type: Boolean,
      default: true
    },
    enableEmailAlerts: {
      type: Boolean,
      default: true
    },
    dailyDigestTime: {
      type: String,
      default: '08:00 AM'
    },
    // Flag indicating seeded demo data
    isSeed: {
      type: Boolean,
      default: false
    }
  },
  {
    timestamps: true
  }
);

settingsSchema.set('toJSON', {
  transform: (doc, ret) => {
    delete ret._id;
    delete ret.__v;
    return ret;
  }
});

const Settings = mongoose.model('Settings', settingsSchema);

module.exports = Settings;
