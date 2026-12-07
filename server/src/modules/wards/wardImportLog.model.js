/**
 * src/modules/wards/wardImportLog.model.js
 *
 * Purpose:
 * Stores GBA ward import provenance, diff summaries, and pre-import snapshots
 * to support safe auditing and rollback of ward dataset imports.
 */

const mongoose = require('mongoose');

const wardImportLogSchema = new mongoose.Schema(
  {
    importId: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    sourceDataset: {
      type: String,
      required: true,
      trim: true
    },
    sourceVersion: {
      type: String,
      required: true,
      trim: true
    },
    effectiveDate: {
      type: Date,
      required: true
    },
    mode: {
      type: String,
      enum: ['dry-run', 'apply', 'rollback'],
      required: true
    },
    summary: {
      totalSource: { type: Number, default: 0 },
      newWards: { type: Number, default: 0 },
      renamedWards: { type: Number, default: 0 },
      changedBoundaries: { type: Number, default: 0 },
      changedMappings: { type: Number, default: 0 },
      unchangedWards: { type: Number, default: 0 },
      potentiallyRemoved: { type: Number, default: 0 }
    },
    // Snapshot of previous ward documents for rollback (stored on apply)
    previousSnapshot: {
      type: [mongoose.Schema.Types.Mixed],
      default: []
    },
    rolledBackAt: {
      type: Date,
      default: null
    },
    executedBy: {
      type: String,
      trim: true,
      default: 'CLI Importer'
    }
  },
  { timestamps: true }
);

const WardImportLog = mongoose.model('WardImportLog', wardImportLogSchema);

module.exports = WardImportLog;
