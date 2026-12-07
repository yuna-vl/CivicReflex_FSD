/**
 * src/modules/stats/portalStats.model.js
 *
 * Singleton document storing persistent portal-wide counters (e.g. totalVisitors).
 */

const mongoose = require('mongoose');

const portalStatsSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: 'global'
    },
    totalVisitors: {
      type: Number,
      default: 0,
      min: 0
    }
  },
  {
    timestamps: true
  }
);

const PortalStats = mongoose.model('PortalStats', portalStatsSchema);

module.exports = PortalStats;
