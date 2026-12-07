/**
 * src/modules/duplicates/mergeRecord.model.js
 *
 * Purpose:
 * Tracks authority-controlled duplicate merge and unmerge operations.
 * Preserves pre-merge statuses so eligible merges can be safely reversed
 * and enforces a partial unique index on active duplicateReportId merges.
 */

const mongoose = require('mongoose');

const actorSchema = new mongoose.Schema(
  {
    userCode: { type: String, required: true, trim: true },
    name: { type: String, required: true, trim: true },
    role: { type: String, required: true, trim: true }
  },
  { _id: false }
);

const mergeRecordSchema = new mongoose.Schema(
  {
    mergeId: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    canonicalReportId: {
      type: String,
      required: true,
      trim: true
    },
    canonicalTicketNumber: {
      type: String,
      trim: true,
      default: null
    },
    duplicateReportId: {
      type: String,
      required: true,
      trim: true
    },
    duplicateTicketNumber: {
      type: String,
      trim: true,
      default: null
    },
    status: {
      type: String,
      enum: ['active', 'reversed'],
      default: 'active'
    },
    reason: {
      type: String,
      required: true,
      trim: true
    },
    actor: {
      type: actorSchema,
      required: true
    },
    mergedAt: {
      type: Date,
      default: Date.now
    },
    previousDuplicateReportStatus: {
      type: String,
      required: true
    },
    previousDuplicateModerationStatus: {
      type: String,
      default: 'None'
    },
    previousDuplicateTicketStatus: {
      type: String,
      default: null
    },
    reversedAt: {
      type: Date,
      default: null
    },
    reversedBy: {
      type: actorSchema,
      default: null
    },
    reverseReason: {
      type: String,
      trim: true,
      default: null
    },
    metadata: {
      radiusMeters: { type: Number, default: null },
      windowDays: { type: Number, default: null },
      distanceMeters: { type: Number, default: null }
    }
  },
  {
    timestamps: true
  }
);

// Prevent concurrent/duplicate active merges of the same duplicate report
mergeRecordSchema.index(
  { duplicateReportId: 1 },
  { unique: true, partialFilterExpression: { status: 'active' } }
);
mergeRecordSchema.index({ canonicalReportId: 1, mergedAt: -1 });
mergeRecordSchema.index({ status: 1, mergedAt: -1 });

module.exports = mongoose.model('MergeRecord', mergeRecordSchema);
