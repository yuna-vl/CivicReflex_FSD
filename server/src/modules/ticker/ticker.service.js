/**
 * src/modules/ticker/ticker.service.js
 *
 * Purpose:
 * Builds the live, public-safe Civic Activity Ticker feed directly from MongoDB
 * aggregations and active non-expired Official Notices.
 * - Uses completed Verification timeline timestamp for resolution analytics.
 * - Uses Asia/Kolkata (IST, UTC+05:30) Monday 00:00 calendar-week boundaries.
 * - Requires >= 2 distinct reporters for Blind Spot cluster announcements.
 * - Filters expired Official Notices even on Redis cache hits.
 * - Uses single-flight in-flight promise guard to prevent cache stampedes.
 * - Gracefully bypasses Redis cache when Redis is unavailable.
 */

const Report = require('../reports/report.model');
const Ticket = require('../tickets/ticket.model');
const OfficialNotice = require('../notices/officialNotice.model');

const TICKER_CACHE_KEY = 'civicreflex:ticker:v1';
const TICKER_CACHE_TTL_SEC = 30;
const IST_OFFSET_MS = 330 * 60 * 1000; // Asia/Kolkata is fixed UTC+05:30

let inFlightTickerPromise = null;

/**
 * Returns { weekStart, weekEnd } in UTC representing Monday 00:00:00 IST
 * to next Monday 00:00:00 IST for the given Date.
 */
const getStartOfCalendarWeek = (now = new Date()) => {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const istDay = ist.getUTCDay(); // 0=Sun..6=Sat in IST
  const diffToMonday = istDay === 0 ? 6 : istDay - 1;
  ist.setUTCDate(ist.getUTCDate() - diffToMonday);
  ist.setUTCHours(0, 0, 0, 0);
  return new Date(ist.getTime() - IST_OFFSET_MS);
};

const getCalendarWeekBoundsIST = (now = new Date()) => {
  const weekStart = getStartOfCalendarWeek(now);
  const weekEnd = new Date(weekStart.getTime() + 7 * 24 * 60 * 60 * 1000);
  return { weekStart, weekEnd };
};

const tryGetCachedTicker = async (now = new Date()) => {
  try {
    const { redisConnection } = require('../../queues/redisConnection');
    if (!redisConnection || redisConnection.status !== 'ready') return null;
    const raw = await Promise.race([
      redisConnection.get(TICKER_CACHE_KEY),
      new Promise((resolve) => setTimeout(() => resolve(null), 150))
    ]);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || !Array.isArray(parsed.items)) return null;

    // Always re-filter Official Notices against current time so expired notices never leak from cache
    const filteredItems = parsed.items.filter((item) => {
      if (item.type !== 'official_notice') return true;
      if (!item.expiresAt) return false;
      return new Date(item.expiresAt) > now;
    });

    return {
      ...parsed,
      items: filteredItems,
      cached: true
    };
  } catch {
    return null;
  }
};

const trySetCachedTicker = async (payload) => {
  try {
    const { redisConnection } = require('../../queues/redisConnection');
    if (!redisConnection || redisConnection.status !== 'ready') return;
    await Promise.race([
      redisConnection.set(TICKER_CACHE_KEY, JSON.stringify(payload), 'EX', TICKER_CACHE_TTL_SEC),
      new Promise((resolve) => setTimeout(resolve, 150))
    ]);
  } catch {
    // Ignore Redis cache write errors
  }
};

const getWeeklyResolutionSummary = async (now) => {
  const { weekStart, weekEnd } = getCalendarWeekBoundsIST(now);
  const agg = await Ticket.aggregate([
    {
      $match: {
        currentStatus: { $in: ['Resolved', 'Citizen-Confirmed'] }
      }
    },
    {
      $addFields: {
        verificationDates: {
          $map: {
            input: {
              $filter: {
                input: { $ifNull: ['$timeline', []] },
                as: 'stageItem',
                cond: {
                  $and: [
                    { $eq: ['$$stageItem.stage', 'Verification'] },
                    { $eq: ['$$stageItem.completed', true] },
                    { $eq: [{ $type: '$$stageItem.date' }, 'date'] }
                  ]
                }
              }
            },
            as: 'v',
            in: '$$v.date'
          }
        },
        startAt: { $ifNull: ['$submissionDate', '$createdAt'] }
      }
    },
    {
      $addFields: {
        resolvedAt: {
          $ifNull: [
            { $arrayElemAt: ['$verificationDates', 0] },
            { $ifNull: ['$updatedAt', '$createdAt'] }
          ]
        }
      }
    },
    {
      $match: {
        resolvedAt: { $gte: weekStart, $lt: weekEnd }
      }
    },
    {
      $project: {
        durationHours: {
          $cond: [
            {
              $and: [
                { $eq: [{ $type: '$resolvedAt' }, 'date'] },
                { $eq: [{ $type: '$startAt' }, 'date'] },
                { $gt: ['$resolvedAt', '$startAt'] }
              ]
            },
            { $divide: [{ $subtract: ['$resolvedAt', '$startAt'] }, 3600000] },
            null
          ]
        }
      }
    },
    {
      $group: {
        _id: null,
        resolvedCount: { $sum: 1 },
        avgHours: { $avg: '$durationHours' }
      }
    }
  ]);

  const row = agg[0];
  if (!row || !row.resolvedCount) {
    return {
      id: 'weekly-resolution-empty',
      type: 'weekly_stats',
      label: 'Latest Notice',
      text: 'No grievances resolved yet this calendar week; live SLA tracking is active across GBA wards.',
      timestamp: now.toISOString(),
      meta: { resolvedCount: 0, avgHours: null }
    };
  }

  const count = row.resolvedCount;
  const avgHours = row.avgHours !== null && Number.isFinite(row.avgHours)
    ? Math.max(1, Math.round(row.avgHours))
    : null;

  return {
    id: `weekly-resolution-${weekStart.toISOString().slice(0, 10)}`,
    type: 'weekly_stats',
    label: 'Latest Notice',
    text: `${count} grievance${count === 1 ? '' : 's'} resolved this week${avgHours !== null ? `; average resolution time ${avgHours} hour${avgHours === 1 ? '' : 's'}` : ''}.`,
    timestamp: now.toISOString(),
    meta: { resolvedCount: count, avgHours }
  };
};

const getWard24hActivity = async (now) => {
  const since = new Date(now.getTime() - 24 * 60 * 60 * 1000);
  const rows = await Report.aggregate([
    {
      $match: {
        createdAt: { $gte: since },
        moderationStatus: { $ne: 'Rejected' },
        wardNumber: { $nin: [null, '', 'Unassigned'] }
      }
    },
    {
      $group: {
        _id: {
          wardUid: '$wardUid',
          wardNumber: '$wardNumber',
          corporationName: '$corporationName',
          category: '$category'
        },
        count: { $sum: 1 },
        latestAt: { $max: '$createdAt' }
      }
    },
    { $sort: { count: -1, latestAt: -1 } },
    { $limit: 4 }
  ]);

  return rows.map((r) => {
    const wardLabel = r._id.wardNumber ? `Ward ${r._id.wardNumber}` : 'GBA Ward';
    const corpSuffix = r._id.corporationName && r._id.corporationName !== 'Unassigned'
      ? ` (${r._id.corporationName})`
      : '';
    return {
      id: `ward-24h-${r._id.wardUid || r._id.wardNumber}-${r._id.category}`,
      type: 'ward_activity',
      label: 'Ward Activity',
      text: `${wardLabel}${corpSuffix}: ${r.count} new ${r._id.category} report${r.count === 1 ? '' : 's'} in the last 24 hours.`,
      timestamp: r.latestAt ? new Date(r.latestAt).toISOString() : now.toISOString(),
      meta: {
        wardUid: r._id.wardUid || null,
        wardNumber: r._id.wardNumber,
        category: r._id.category,
        count: r.count
      }
    };
  });
};

const pickBestLandmark = (landmarks, wardNumber) => {
  const counts = new Map();
  for (const raw of landmarks || []) {
    const clean = typeof raw === 'string' ? raw.trim() : '';
    if (!clean) continue;
    counts.set(clean, (counts.get(clean) || 0) + 1);
  }
  if (counts.size > 0) {
    return Array.from(counts.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0];
  }
  return wardNumber && wardNumber !== 'Unassigned' ? `Ward ${wardNumber}` : 'Bengaluru';
};

const getBlindSpotClusterActivity = async (now) => {
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  const clusters = await Report.aggregate([
    {
      $match: {
        createdAt: { $gte: since },
        moderationStatus: { $ne: 'Rejected' },
        'geo.coordinates.1': { $exists: true },
        $or: [
          { type: 'experience' },
          { category: { $in: ['Streetlight Issues', 'Footpath and Accessibility', 'Public Safety'] } }
        ]
      }
    },
    {
      $project: {
        wardNumber: 1,
        wardUid: 1,
        landmark: 1,
        category: 1,
        createdAt: 1,
        createdByStr: {
          $cond: [
            {
              $and: [
                { $ne: ['$createdBy', null] },
                { $ne: [{ $toString: '$createdBy' }, ''] }
              ]
            },
            { $toString: '$createdBy' },
            '$$REMOVE'
          ]
        },
        cellLng: { $round: [{ $divide: [{ $arrayElemAt: ['$geo.coordinates', 0] }, 0.002] }, 0] },
        cellLat: { $round: [{ $divide: [{ $arrayElemAt: ['$geo.coordinates', 1] }, 0.002] }, 0] }
      }
    },
    {
      $group: {
        _id: { cellLat: '$cellLat', cellLng: '$cellLng' },
        count: { $sum: 1 },
        distinctReporters: { $addToSet: '$createdByStr' },
        landmarks: { $push: '$landmark' },
        wardNumber: { $first: '$wardNumber' },
        category: { $first: '$category' },
        latestAt: { $max: '$createdAt' }
      }
    },
    {
      $addFields: {
        distinctReporterCount: { $size: '$distinctReporters' }
      }
    },
    {
      $match: {
        count: { $gte: 2 },
        distinctReporterCount: { $gte: 2 }
      }
    },
    { $sort: { latestAt: -1, count: -1 } },
    { $limit: 3 }
  ]);

  return clusters.map((c) => {
    const place = pickBestLandmark(c.landmarks, c.wardNumber);
    return {
      id: `blindspot-${c._id.cellLat}-${c._id.cellLng}`,
      type: 'blindspot_cluster',
      label: 'Blind Spot',
      text: `Blind Spot cluster flagged near ${place} (${c.count} ${c.category} reports).`,
      timestamp: c.latestAt ? new Date(c.latestAt).toISOString() : now.toISOString(),
      meta: {
        landmark: place,
        count: c.count,
        distinctReporterCount: c.distinctReporterCount,
        category: c.category
      }
    };
  });
};

const getActiveOfficialNoticeItems = async (now) => {
  const notices = await OfficialNotice.find({
    isActive: true,
    publishedAt: { $lte: now },
    expiresAt: { $gt: now }
  })
    .sort({ publishedAt: -1 })
    .limit(5)
    .lean();

  return notices.map((n) => ({
    id: `notice-${n._id.toString()}`,
    type: 'official_notice',
    label: 'Official Notice',
    text: `${n.title}: ${n.message}${n.targetArea ? ` (${n.targetArea})` : ''}`,
    sourceName: n.sourceName,
    sourceUrl: n.sourceUrl,
    expiresAt: n.expiresAt ? new Date(n.expiresAt).toISOString() : null,
    timestamp: n.publishedAt ? new Date(n.publishedAt).toISOString() : now.toISOString()
  }));
};

const buildAndCacheTickerFeed = async ({ writeCache = true } = {}) => {
  const now = new Date();
  const [notices, weekly, wardActivity, blindSpots] = await Promise.all([
    getActiveOfficialNoticeItems(now),
    getWeeklyResolutionSummary(now),
    getWard24hActivity(now),
    getBlindSpotClusterActivity(now)
  ]);

  const rawItems = [...notices, weekly, ...wardActivity, ...blindSpots].filter(Boolean);
  const seenKeys = new Set();
  const items = [];
  for (const item of rawItems) {
    const key = `${item.id}:${item.text}`;
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    items.push(item);
  }

  const payload = {
    items,
    generatedAt: now.toISOString(),
    cached: false
  };

  if (writeCache) {
    await trySetCachedTicker(payload);
  }
  return payload;
};

const getPublicTickerFeed = async ({ skipCache = false } = {}) => {
  const now = new Date();
  if (!skipCache) {
    const cached = await tryGetCachedTicker(now);
    if (cached) {
      return cached;
    }

    if (inFlightTickerPromise) {
      return inFlightTickerPromise;
    }

    inFlightTickerPromise = buildAndCacheTickerFeed({ writeCache: true }).finally(() => {
      inFlightTickerPromise = null;
    });
    return inFlightTickerPromise;
  }

  return buildAndCacheTickerFeed({ writeCache: false });
};

module.exports = {
  getPublicTickerFeed,
  getStartOfCalendarWeek,
  getCalendarWeekBoundsIST
};
