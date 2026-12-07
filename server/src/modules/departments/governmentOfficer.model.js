/**
 * src/modules/departments/governmentOfficer.model.js
 *
 * Purpose:
 * Stores government-published officer records separately from CivicReflex application users.
 * Preserves names, designations, phone numbers, and emails exactly as published in official
 * Greater Bengaluru Authority (GBA) and City Corporation contact lists, along with source
 * provenance and data quality/conflict flags.
 */

const mongoose = require('mongoose');

const governmentOfficerSchema = new mongoose.Schema(
  {
    officerUid: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    nameAsPublished: {
      type: String,
      required: [true, 'Published officer name is required'],
      trim: true
    },
    designationAsPublished: {
      type: String,
      required: [true, 'Published designation is required'],
      trim: true
    },
    phoneAsPublished: {
      type: String,
      trim: true,
      default: ''
    },
    phoneNormalizedDigits: {
      type: String,
      trim: true,
      default: ''
    },
    emailAsPublished: {
      type: String,
      trim: true,
      default: ''
    },
    administrativeLevel: {
      type: String,
      enum: ['GBA Head Office', 'City Corporation', 'Zone'],
      required: true
    },
    dataQualityFlags: {
      type: [String],
      default: []
    },
    conflictGroupKey: {
      type: String,
      trim: true,
      default: null
    },
    source: {
      title: { type: String, required: true, trim: true },
      url: { type: String, required: true, trim: true },
      asOfDate: { type: String, required: true, trim: true },
      datasetFile: { type: String, required: true, trim: true },
      serialNo: { type: Number, default: null }
    },
    verificationStatus: {
      type: String,
      required: true,
      trim: true,
      default: 'Source snapshot: 08 Dec 2025 — current appointment not reverified'
    },
    verificationState: {
      type: String,
      enum: ['published_unreverified', 'verified', 'awaiting_verification', 'conflict_flagged'],
      default: 'published_unreverified'
    },
    lastVerifiedAt: {
      type: Date,
      default: null
    },
    manuallyVerified: {
      type: Boolean,
      default: false
    },
    isActive: {
      type: Boolean,
      default: true
    }
  },
  {
    timestamps: true
  }
);

governmentOfficerSchema.index({ administrativeLevel: 1, nameAsPublished: 1 });
governmentOfficerSchema.index({ phoneNormalizedDigits: 1 });
governmentOfficerSchema.index({ verificationState: 1 });

governmentOfficerSchema.set('toJSON', {
  transform: (doc, ret) => {
    ret.id = ret._id;
    delete ret.__v;
    return ret;
  }
});

const GovernmentOfficer = mongoose.model('GovernmentOfficer', governmentOfficerSchema);

module.exports = GovernmentOfficer;
