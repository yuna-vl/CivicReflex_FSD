/**
 * src/modules/departments/directorateImportLog.model.js
 *
 * Purpose:
 * Records dry-run and apply executions of the official GBA / City Corporations
 * directorate CSV importer for auditability and idempotency verification.
 */

const mongoose = require('mongoose');

const directorateImportLogSchema = new mongoose.Schema(
  {
    importId: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    mode: {
      type: String,
      enum: ['dry-run', 'apply'],
      required: true
    },
    asOfDate: {
      type: String,
      required: true,
      trim: true
    },
    sourceFiles: {
      type: [String],
      default: []
    },
    summary: {
      totalSourceRows: { type: Number, default: 0 },
      gbaRows: { type: Number, default: 0 },
      corporationRows: { type: Number, default: 0 },
      officersCreated: { type: Number, default: 0 },
      officersUpdated: { type: Number, default: 0 },
      officersUnchanged: { type: Number, default: 0 },
      assignmentsCreated: { type: Number, default: 0 },
      assignmentsUpdated: { type: Number, default: 0 },
      assignmentsUnchanged: { type: Number, default: 0 },
      conflictsCount: { type: Number, default: 0 },
      dataQualityFlagsCount: { type: Number, default: 0 }
    },
    conflicts: {
      type: [mongoose.Schema.Types.Mixed],
      default: []
    },
    executedBy: {
      type: String,
      trim: true,
      default: 'CLI Importer'
    }
  },
  {
    timestamps: true
  }
);

const DirectorateImportLog = mongoose.model('DirectorateImportLog', directorateImportLogSchema);

module.exports = DirectorateImportLog;
