/**
 * src/modules/workers/workerHeartbeat.model.js
 *
 * Tracks live BullMQ worker process heartbeats in MongoDB so Admin telemetry
 * reflects genuine worker health rather than assuming online status.
 */

const mongoose = require('mongoose');

const workerHeartbeatSchema = new mongoose.Schema(
  {
    workerId: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    pid: {
      type: Number,
      required: true
    },
    status: {
      type: String,
      enum: ['online', 'stopped'],
      default: 'online'
    },
    queues: {
      type: [String],
      default: []
    },
    flags: {
      type: mongoose.Schema.Types.Mixed,
      default: {}
    },
    startedAt: {
      type: Date,
      default: Date.now
    },
    lastHeartbeatAt: {
      type: Date,
      default: Date.now
    },
    stoppedAt: {
      type: Date,
      default: null
    }
  },
  {
    timestamps: true
  }
);

workerHeartbeatSchema.index({ status: 1, lastHeartbeatAt: -1 });

module.exports = mongoose.model('WorkerHeartbeat', workerHeartbeatSchema);
