/**
 * src/modules/sla/slaSweepLog.model.js
 *
 * Purpose:
 * Records execution statistics and health telemetry for each scheduled or manual SLA sweep.
 */

const mongoose = require('mongoose');

const slaSweepLogSchema = new mongoose.Schema(
  {
    runId: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    mode: {
      type: String,
      enum: ['live', 'dry-run'],
      default: 'live'
    },
    startedAt: {
      type: Date,
      required: true
    },
    completedAt: {
      type: Date,
      default: null
    },
    durationMs: {
      type: Number,
      default: 0
    },
    ticketsScanned: {
      type: Number,
      default: 0
    },
    warningsGenerated: {
      type: Number,
      default: 0
    },
    breachesGenerated: {
      type: Number,
      default: 0
    },
    adminEscalationsGenerated: {
      type: Number,
      default: 0
    },
    unassignedEscalationsGenerated: {
      type: Number,
      default: 0
    },
    skipped: {
      type: Number,
      default: 0
    },
    errorCount: {
      type: Number,
      default: 0
    },
    errorMessages: {
      type: [String],
      default: []
    },
    status: {
      type: String,
      enum: ['success', 'partial', 'failed'],
      default: 'success'
    }
  },
  {
    timestamps: true
  }
);

slaSweepLogSchema.index({ startedAt: -1 });
slaSweepLogSchema.index({ status: 1, completedAt: -1 });

const SlaSweepLog = mongoose.model('SlaSweepLog', slaSweepLogSchema);

module.exports = SlaSweepLog;
