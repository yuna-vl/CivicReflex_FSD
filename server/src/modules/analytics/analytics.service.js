/**
 * src/modules/analytics/analytics.service.js
 *
 * Production-grade MongoDB Aggregation Analytics for Municipal Authorities & Admins.
 * - Enforces role-based and department/ward/corporation scoping before aggregation.
 * - Excludes seed data and merged duplicate records from canonical workload counts.
 * - Computes SLA compliance from actual Ticket SLA fields (respecting paused clocks).
 * - Uses UTC consistently for trend bucketing and fills zero-count days.
 * - Requires zero Redis dependency.
 */

const Report = require('../reports/report.model');
const Ticket = require('../tickets/ticket.model');
const User = require('../users/user.model');
const ApiError = require('../../utils/ApiError');

const ALLOWED_ANALYTICS_ROLES = new Set(['authority', 'admin']);
const RESOLVED_STATUSES = ['Resolved', 'Citizen-Confirmed'];
const TERMINAL_EXCLUDED_FROM_ACTIVE = [
  'Resolved',
  'Citizen-Confirmed',
  'Rejected by Moderation',
  'Duplicate'
];

const assertAnalyticsActor = (actor) => {
  if (!actor || !ALLOWED_ANALYTICS_ROLES.has(actor.role)) {
    throw new ApiError(403, 'Only authorized municipal authority or admin roles can access authority analytics');
  }
};

/**
 * Resolves and enforces caller scope (department, ward, corporationId) before aggregation.
 * Prevents IDOR by rejecting cross-scope filter attempts by scoped authority users.
 */
const resolveAnalyticsScope = async (actor, queryParams = {}) => {
  assertAnalyticsActor(actor);

  let dbUser = null;
  if (actor.role === 'authority' && (actor._id || actor.id)) {
    dbUser = await User.findById(actor._id || actor.id)
      .select('role department ward corporationId')
      .lean();
  }

  const effectiveActor = dbUser || actor;
  const scope = {
    corporationId: null,
    wardUid: null,
    ward: null,
    department: null,
    category: queryParams.category ? String(queryParams.category).trim() : null,
    status: queryParams.status ? String(queryParams.status).trim() : null
  };

  const reqCorpId =
    queryParams.corporationId !== undefined && queryParams.corporationId !== ''
      ? Number(queryParams.corporationId)
      : null;
  const reqWardUid = queryParams.wardUid ? String(queryParams.wardUid).trim() : null;
  const reqWard = queryParams.ward ? String(queryParams.ward).trim() : null;
  const reqDept = queryParams.department ? String(queryParams.department).trim() : null;

  if (effectiveActor.role === 'authority') {
    const actorDept = effectiveActor.department && effectiveActor.department !== 'All'
      ? String(effectiveActor.department).trim()
      : null;
    const actorWard = effectiveActor.ward && effectiveActor.ward !== 'All'
      ? String(effectiveActor.ward).trim()
      : null;
    const actorCorpId =
      effectiveActor.corporationId !== undefined && effectiveActor.corporationId !== null
        ? Number(effectiveActor.corporationId)
        : null;

    if (actorCorpId !== null && reqCorpId !== null && reqCorpId !== actorCorpId) {
      throw new ApiError(403, 'Cross-corporation analytics access is forbidden for your authority scope');
    }
    if (actorDept && reqDept && reqDept !== actorDept) {
      throw new ApiError(403, 'Cross-department analytics access is forbidden for your authority scope');
    }
    if (actorWard && ((reqWard && reqWard !== actorWard) || (reqWardUid && reqWardUid !== actorWard))) {
      throw new ApiError(403, 'Cross-ward analytics access is forbidden for your authority scope');
    }

    scope.corporationId = actorCorpId ?? reqCorpId;
    scope.department = actorDept ?? reqDept;
    if (actorWard) {
      if (actorWard.startsWith('GBA-')) scope.wardUid = actorWard;
      else scope.ward = actorWard;
    } else {
      scope.wardUid = reqWardUid;
      scope.ward = reqWard;
    }
  } else {
    scope.corporationId = Number.isFinite(reqCorpId) ? reqCorpId : null;
    scope.wardUid = reqWardUid;
    scope.ward = reqWard;
    scope.department = reqDept;
  }

  return scope;
};

const parseDateBounds = (queryParams = {}) => {
  const { range = '30d', startDate, endDate } = queryParams;
  const now = new Date();
  let start = null;
  let end = null;

  if (startDate || endDate) {
    if (startDate) {
      const parsedStart = new Date(startDate);
      if (Number.isNaN(parsedStart.getTime())) throw new ApiError(400, 'Invalid startDate');
      start = new Date(Date.UTC(parsedStart.getUTCFullYear(), parsedStart.getUTCMonth(), parsedStart.getUTCDate(), 0, 0, 0, 0));
    }
    if (endDate) {
      const parsedEnd = new Date(endDate);
      if (Number.isNaN(parsedEnd.getTime())) throw new ApiError(400, 'Invalid endDate');
      end = new Date(Date.UTC(parsedEnd.getUTCFullYear(), parsedEnd.getUTCMonth(), parsedEnd.getUTCDate(), 23, 59, 59, 999));
    }
    if (start && end && start > end) {
      throw new ApiError(400, 'startDate cannot be after endDate');
    }
    return { range: 'custom', start, end: end || now };
  }

  const daysMap = { '7d': 7, '30d': 30, '90d': 90 };
  if (range && daysMap[range]) {
    const days = daysMap[range];
    const endUtc = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59, 999));
    const startUtc = new Date(endUtc.getTime() - (days - 1) * 24 * 60 * 60 * 1000);
    startUtc.setUTCHours(0, 0, 0, 0);
    return { range, start: startUtc, end: endUtc };
  }

  return { range: 'all', start: null, end: null };
};

const buildReportMatch = (scope, dateBounds = {}) => {
  const match = {
    isSeed: { $ne: true }
  };
  if (scope.corporationId !== null && Number.isFinite(scope.corporationId)) {
    match.corporationId = scope.corporationId;
  }
  if (scope.wardUid) {
    match.wardUid = scope.wardUid;
  } else if (scope.ward) {
    match.wardNumber = scope.ward;
  }
  if (scope.department) {
    match.assignedDepartment = scope.department;
  }
  if (scope.category) {
    match.category = scope.category;
  }
  if (scope.status) {
    match.status = scope.status;
  }
  if (dateBounds.start || dateBounds.end) {
    match.reportedAt = {};
    if (dateBounds.start) match.reportedAt.$gte = dateBounds.start;
    if (dateBounds.end) match.reportedAt.$lte = dateBounds.end;
  }
  return match;
};

const buildTicketMatch = (scope, dateBounds = {}) => {
  const match = {
    isSeed: { $ne: true },
    canonicalTicketNumber: null,
    currentStatus: { $ne: 'Duplicate' }
  };
  if (scope.corporationId !== null && Number.isFinite(scope.corporationId)) {
    match.corporationId = scope.corporationId;
  }
  if (scope.wardUid) {
    match.wardUid = scope.wardUid;
  } else if (scope.ward) {
    match.ward = scope.ward;
  }
  if (scope.department) {
    match['assignedAuthority.department'] = scope.department;
  }
  if (scope.category) {
    match.category = scope.category;
  }
  if (scope.status) {
    match.currentStatus = scope.status;
  }
  if (dateBounds.start || dateBounds.end) {
    match.submissionDate = {};
    if (dateBounds.start) match.submissionDate.$gte = dateBounds.start;
    if (dateBounds.end) match.submissionDate.$lte = dateBounds.end;
  }
  return match;
};

/**
 * 1. Authority Overview KPIs
 */
const getOverviewAnalytics = async (actor, queryParams = {}) => {
  const scope = await resolveAnalyticsScope(actor, queryParams);
  const dateBounds = queryParams.startDate || queryParams.endDate || queryParams.range
    ? parseDateBounds(queryParams)
    : { start: null, end: null };

  const reportMatch = buildReportMatch(scope, dateBounds);
  const ticketMatch = buildTicketMatch(scope, dateBounds);
  const now = new Date();

  const [reportAgg, ticketAgg] = await Promise.all([
    Report.aggregate([
      { $match: reportMatch },
      {
        $group: {
          _id: null,
          totalCanonical: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: [{ $ifNull: ['$canonicalReportId', null] }, null] },
                    { $ne: ['$status', 'Duplicate'] },
                    { $ne: ['$status', 'Rejected by Moderation'] }
                  ]
                },
                1,
                0
              ]
            }
          },
          openReports: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: [{ $ifNull: ['$canonicalReportId', null] }, null] },
                    { $not: [{ $in: ['$status', TERMINAL_EXCLUDED_FROM_ACTIVE] }] }
                  ]
                },
                1,
                0
              ]
            }
          },
          verifiedReports: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: [{ $ifNull: ['$canonicalReportId', null] }, null] },
                    {
                      $or: [
                        { $eq: ['$status', 'Verified'] },
                        { $gt: ['$verifiedCount', 0] }
                      ]
                    },
                    { $ne: ['$status', 'Rejected by Moderation'] }
                  ]
                },
                1,
                0
              ]
            }
          },
          inProgressReports: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: [{ $ifNull: ['$canonicalReportId', null] }, null] },
                    { $in: ['$status', ['Assigned', 'In Progress']] }
                  ]
                },
                1,
                0
              ]
            }
          },
          resolvedReports: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $eq: [{ $ifNull: ['$canonicalReportId', null] }, null] },
                    { $in: ['$status', RESOLVED_STATUSES] }
                  ]
                },
                1,
                0
              ]
            }
          },
          rejectedReports: {
            $sum: {
              $cond: [{ $eq: ['$status', 'Rejected by Moderation'] }, 1, 0]
            }
          },
          duplicateReports: {
            $sum: {
              $cond: [
                {
                  $or: [
                    { $eq: ['$status', 'Duplicate'] },
                    { $ne: [{ $ifNull: ['$canonicalReportId', null] }, null] }
                  ]
                },
                1,
                0
              ]
            }
          }
        }
      }
    ]),
    Ticket.aggregate([
      { $match: ticketMatch },
      {
        $group: {
          _id: null,
          overdueTickets: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $not: [{ $in: ['$currentStatus', TERMINAL_EXCLUDED_FROM_ACTIVE] }] },
                    { $eq: [{ $ifNull: ['$slaPausedAt', null] }, null] },
                    { $ne: ['$currentStatus', 'Clarification Requested'] },
                    {
                      $or: [
                        { $ne: [{ $ifNull: ['$slaBreachedAt', null] }, null] },
                        { $gte: [{ $ifNull: ['$escalationLevel', 0] }, 1] },
                        {
                          $and: [
                            { $ne: [{ $ifNull: ['$expectedResolutionDate', null] }, null] },
                            { $lt: ['$expectedResolutionDate', now] }
                          ]
                        }
                      ]
                    }
                  ]
                },
                1,
                0
              ]
            }
          },
          avgResolutionHours: {
            $avg: {
              $cond: [
                {
                  $and: [
                    { $in: ['$currentStatus', RESOLVED_STATUSES] },
                    { $ne: [{ $ifNull: ['$resolvedAt', null] }, null] },
                    { $ne: [{ $ifNull: ['$submissionDate', null] }, null] }
                  ]
                },
                {
                  $max: [
                    0,
                    {
                      $divide: [
                        {
                          $subtract: [
                            { $subtract: ['$resolvedAt', '$submissionDate'] },
                            { $ifNull: ['$slaTotalPausedMs', 0] }
                          ]
                        },
                        3600000
                      ]
                    }
                  ]
                },
                null
              ]
            }
          }
        }
      }
    ])
  ]);

  const r = reportAgg[0] || {};
  const tk = ticketAgg[0] || {};
  const totalReports = r.totalCanonical || 0;
  const resolvedReports = r.resolvedReports || 0;
  const resolutionRate = totalReports > 0
    ? Math.round((resolvedReports / totalReports) * 1000) / 10
    : null;
  const avgResolutionTimeHours = typeof tk.avgResolutionHours === 'number'
    ? Math.round(tk.avgResolutionHours * 10) / 10
    : null;

  return {
    totalReports,
    openReports: r.openReports || 0,
    verifiedReports: r.verifiedReports || 0,
    inProgressReports: r.inProgressReports || 0,
    resolvedReports,
    rejectedReports: r.rejectedReports || 0,
    duplicateReports: r.duplicateReports || 0,
    overdueTickets: tk.overdueTickets || 0,
    resolutionRate,
    avgResolutionTimeHours
  };
};

/**
 * 2. Ward-wise Analytics (grouped strictly by globally unique wardUid)
 */
const getWardAnalytics = async (actor, queryParams = {}) => {
  const scope = await resolveAnalyticsScope(actor, queryParams);
  const dateBounds = queryParams.startDate || queryParams.endDate || queryParams.range
    ? parseDateBounds(queryParams)
    : { start: null, end: null };

  const page = Math.max(1, Number(queryParams.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(queryParams.limit) || 25));
  const skip = (page - 1) * limit;
  const now = new Date();

  const ticketMatch = buildTicketMatch(scope, dateBounds);
  // Exclude rejected tickets from active ward workload
  if (!scope.status) {
    ticketMatch.currentStatus = { $nin: ['Rejected by Moderation', 'Duplicate'] };
  }

  const pipeline = [
    { $match: ticketMatch },
    {
      $group: {
        _id: { $ifNull: ['$wardUid', 'UNASSIGNED'] },
        wardNumber: { $first: { $ifNull: ['$ward', 'Unassigned'] } },
        corporationId: { $first: { $ifNull: ['$corporationId', null] } },
        corporationName: { $first: { $ifNull: ['$corporationName', null] } },
        totalReports: { $sum: 1 },
        openReports: {
          $sum: {
            $cond: [
              { $not: [{ $in: ['$currentStatus', TERMINAL_EXCLUDED_FROM_ACTIVE] }] },
              1,
              0
            ]
          }
        },
        resolvedReports: {
          $sum: {
            $cond: [{ $in: ['$currentStatus', RESOLVED_STATUSES] }, 1, 0]
          }
        },
        overdueTickets: {
          $sum: {
            $cond: [
              {
                $and: [
                  { $not: [{ $in: ['$currentStatus', TERMINAL_EXCLUDED_FROM_ACTIVE] }] },
                  { $eq: [{ $ifNull: ['$slaPausedAt', null] }, null] },
                  { $ne: ['$currentStatus', 'Clarification Requested'] },
                  {
                    $or: [
                      { $ne: [{ $ifNull: ['$slaBreachedAt', null] }, null] },
                      { $gte: [{ $ifNull: ['$escalationLevel', 0] }, 1] },
                      {
                        $and: [
                          { $ne: [{ $ifNull: ['$expectedResolutionDate', null] }, null] },
                          { $lt: ['$expectedResolutionDate', now] }
                        ]
                      }
                    ]
                  }
                ]
              },
              1,
              0
            ]
          }
        },
        avgResolutionHours: {
          $avg: {
            $cond: [
              {
                $and: [
                  { $in: ['$currentStatus', RESOLVED_STATUSES] },
                  { $ne: [{ $ifNull: ['$resolvedAt', null] }, null] },
                  { $ne: [{ $ifNull: ['$submissionDate', null] }, null] }
                ]
              },
              {
                $max: [
                  0,
                  {
                    $divide: [
                      {
                        $subtract: [
                          { $subtract: ['$resolvedAt', '$submissionDate'] },
                          { $ifNull: ['$slaTotalPausedMs', 0] }
                        ]
                      },
                      3600000
                    ]
                  }
                ]
              },
              null
            ]
          }
        }
      }
    },
    { $sort: { totalReports: -1, _id: 1 } },
    {
      $facet: {
        items: [{ $skip: skip }, { $limit: limit }],
        meta: [{ $count: 'total' }]
      }
    }
  ];

  const [agg] = await Ticket.aggregate(pipeline);
  const rawItems = agg?.items || [];
  const total = agg?.meta?.[0]?.total || 0;

  const items = rawItems.map((row) => ({
    wardUid: row._id,
    wardNumber: row.wardNumber,
    wardName: row._id === 'UNASSIGNED'
      ? 'Unassigned (Outside GBA / Pending GPS)'
      : `${row.wardNumber}${row.corporationName ? ` — ${row.corporationName}` : ''}`,
    corporationId: row.corporationId,
    corporationName: row.corporationName,
    totalReports: row.totalReports,
    openReports: row.openReports,
    resolvedReports: row.resolvedReports,
    overdueTickets: row.overdueTickets,
    resolutionRate: row.totalReports > 0
      ? Math.round((row.resolvedReports / row.totalReports) * 1000) / 10
      : null,
    avgResolutionTimeHours: typeof row.avgResolutionHours === 'number'
      ? Math.round(row.avgResolutionHours * 10) / 10
      : null
  }));

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    }
  };
};

/**
 * 3. Daily Complaint Trends (UTC-bucketed with zero-filled missing days)
 */
const getTrendAnalytics = async (actor, queryParams = {}) => {
  const scope = await resolveAnalyticsScope(actor, queryParams);
  const dateBounds = parseDateBounds({
    range: queryParams.range || '7d',
    startDate: queryParams.startDate,
    endDate: queryParams.endDate
  });

  const match = buildReportMatch(scope, dateBounds);
  match.canonicalReportId = null;
  if (!scope.status) {
    match.status = { $nin: ['Duplicate', 'Rejected by Moderation'] };
  }

  const agg = await Report.aggregate([
    { $match: match },
    {
      $group: {
        _id: {
          $dateToString: {
            format: '%Y-%m-%d',
            date: '$reportedAt',
            timezone: 'UTC'
          }
        },
        count: { $sum: 1 },
        resolvedCount: {
          $sum: { $cond: [{ $in: ['$status', RESOLVED_STATUSES] }, 1, 0] }
        }
      }
    },
    { $sort: { _id: 1 } }
  ]);

  const byDate = new Map(agg.map((row) => [row._id, row]));
  const items = [];

  if (dateBounds.start && dateBounds.end) {
    const cursor = new Date(dateBounds.start.getTime());
    const endMs = dateBounds.end.getTime();
    let guard = 0;
    while (cursor.getTime() <= endMs && guard < 400) {
      const key = cursor.toISOString().slice(0, 10);
      const hit = byDate.get(key);
      items.push({
        date: key,
        count: hit?.count || 0,
        resolvedCount: hit?.resolvedCount || 0
      });
      cursor.setUTCDate(cursor.getUTCDate() + 1);
      guard += 1;
    }
  } else {
    for (const row of agg) {
      items.push({
        date: row._id,
        count: row.count,
        resolvedCount: row.resolvedCount
      });
    }
  }

  return {
    range: dateBounds.range,
    timezone: 'UTC',
    startDate: dateBounds.start ? dateBounds.start.toISOString() : null,
    endDate: dateBounds.end ? dateBounds.end.toISOString() : null,
    items
  };
};

/**
 * 4. Department SLA Analytics (respects paused clocks and actual SLA breach/completion state)
 */
const getDepartmentSlaAnalytics = async (actor, queryParams = {}) => {
  const scope = await resolveAnalyticsScope(actor, queryParams);
  const dateBounds = queryParams.startDate || queryParams.endDate || queryParams.range
    ? parseDateBounds(queryParams)
    : { start: null, end: null };

  const page = Math.max(1, Number(queryParams.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(queryParams.limit) || 25));
  const skip = (page - 1) * limit;
  const now = new Date();

  const ticketMatch = buildTicketMatch(scope, dateBounds);
  if (!scope.status) {
    ticketMatch.currentStatus = { $nin: ['Rejected by Moderation', 'Duplicate'] };
  }

  const isBreachedExpr = {
    $cond: [
      { $in: ['$currentStatus', RESOLVED_STATUSES] },
      {
        $or: [
          { $ne: [{ $ifNull: ['$slaBreachedAt', null] }, null] },
          {
            $and: [
              { $ne: [{ $ifNull: ['$expectedResolutionDate', null] }, null] },
              { $ne: [{ $ifNull: ['$resolvedAt', null] }, null] },
              { $gt: ['$resolvedAt', '$expectedResolutionDate'] }
            ]
          }
        ]
      },
      {
        $and: [
          { $eq: [{ $ifNull: ['$slaPausedAt', null] }, null] },
          { $ne: ['$currentStatus', 'Clarification Requested'] },
          {
            $or: [
              { $ne: [{ $ifNull: ['$slaBreachedAt', null] }, null] },
              { $gte: [{ $ifNull: ['$escalationLevel', 0] }, 1] },
              {
                $and: [
                  { $ne: [{ $ifNull: ['$expectedResolutionDate', null] }, null] },
                  { $lt: ['$expectedResolutionDate', now] }
                ]
              }
            ]
          }
        ]
      }
    ]
  };

  const pipeline = [
    { $match: ticketMatch },
    {
      $group: {
        _id: { $ifNull: ['$assignedAuthority.department', 'Unassigned'] },
        totalAssigned: { $sum: 1 },
        resolvedTickets: {
          $sum: { $cond: [{ $in: ['$currentStatus', RESOLVED_STATUSES] }, 1, 0] }
        },
        openTickets: {
          $sum: {
            $cond: [
              { $not: [{ $in: ['$currentStatus', TERMINAL_EXCLUDED_FROM_ACTIVE] }] },
              1,
              0
            ]
          }
        },
        slaBreached: {
          $sum: { $cond: [isBreachedExpr, 1, 0] }
        },
        avgResolutionHours: {
          $avg: {
            $cond: [
              {
                $and: [
                  { $in: ['$currentStatus', RESOLVED_STATUSES] },
                  { $ne: [{ $ifNull: ['$resolvedAt', null] }, null] },
                  { $ne: [{ $ifNull: ['$submissionDate', null] }, null] }
                ]
              },
              {
                $max: [
                  0,
                  {
                    $divide: [
                      {
                        $subtract: [
                          { $subtract: ['$resolvedAt', '$submissionDate'] },
                          { $ifNull: ['$slaTotalPausedMs', 0] }
                        ]
                      },
                      3600000
                    ]
                  }
                ]
              },
              null
            ]
          }
        }
      }
    },
    { $sort: { totalAssigned: -1, _id: 1 } },
    {
      $facet: {
        items: [{ $skip: skip }, { $limit: limit }],
        meta: [{ $count: 'total' }]
      }
    }
  ];

  const [agg] = await Ticket.aggregate(pipeline);
  const rawItems = agg?.items || [];
  const total = agg?.meta?.[0]?.total || 0;

  const items = rawItems.map((row) => {
    const slaCompliant = Math.max(0, row.totalAssigned - row.slaBreached);
    const slaComplianceRate = row.totalAssigned > 0
      ? Math.round((slaCompliant / row.totalAssigned) * 1000) / 10
      : null;

    return {
      department: row._id,
      totalAssigned: row.totalAssigned,
      resolvedTickets: row.resolvedTickets,
      openTickets: row.openTickets,
      slaCompliant,
      slaBreached: row.slaBreached,
      slaComplianceRate,
      avgResolutionTimeHours: typeof row.avgResolutionHours === 'number'
        ? Math.round(row.avgResolutionHours * 10) / 10
        : null
    };
  });

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    }
  };
};

/**
 * 5. Live Authority Blind-Spot Clusters (MongoDB geospatial cell aggregation)
 * Scoped by corporation, wardUid, and category; excludes seed, merged duplicate,
 * and rejected records.
 */
const getBlindSpotClusters = async (actor, queryParams = {}) => {
  const scope = await resolveAnalyticsScope(actor, queryParams);
  const baseMatch = buildReportMatch(scope, queryParams);
  const minCount = Math.max(1, Number(queryParams.minCount) || 2);
  const page = Math.max(1, Number(queryParams.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(queryParams.limit) || 20));
  const skip = (page - 1) * limit;

  const match = {
    ...baseMatch,
    'geo.coordinates.1': { $exists: true },
    $or: [
      { type: 'experience' },
      {
        category: {
          $in: [
            'Streetlight Issues',
            'Streetlights',
            'Footpath and Accessibility',
            'Footpath & Accessibility',
            'Public Safety'
          ]
        }
      }
    ]
  };

  const rows = await Report.aggregate([
    { $match: match },
    {
      $project: {
        reportId: 1,
        ticketNumber: 1,
        wardNumber: 1,
        wardUid: 1,
        corporationName: 1,
        landmark: 1,
        category: 1,
        createdAt: 1,
        lng: { $arrayElemAt: ['$geo.coordinates', 0] },
        lat: { $arrayElemAt: ['$geo.coordinates', 1] },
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
        _id: { cellLat: '$cellLat', cellLng: '$cellLng', wardUid: { $ifNull: ['$wardUid', '$wardNumber'] } },
        count: { $sum: 1 },
        distinctReporters: { $addToSet: '$createdByStr' },
        wardUid: { $first: '$wardUid' },
        wardNumber: { $first: '$wardNumber' },
        corporationName: { $first: '$corporationName' },
        category: { $first: '$category' },
        landmarks: { $push: '$landmark' },
        reportIds: { $push: '$reportId' },
        ticketNumbers: { $push: '$ticketNumber' },
        avgLat: { $avg: '$lat' },
        avgLng: { $avg: '$lng' },
        latestAt: { $max: '$createdAt' }
      }
    },
    {
      $addFields: {
        distinctReporterCount: { $size: '$distinctReporters' }
      }
    },
    { $match: { count: { $gte: minCount } } },
    { $sort: { count: -1, latestAt: -1 } }
  ]);

  const total = rows.length;
  const items = rows.slice(skip, skip + limit).map((row) => {
    const cleanLandmarks = (row.landmarks || []).filter((l) => typeof l === 'string' && l.trim());
    const primaryLandmark = cleanLandmarks[0] || row.wardNumber || 'Unspecified Location';
    return {
      id: `CLU-${row._id.cellLat}-${row._id.cellLng}-${row._id.wardUid || 'UNASSIGNED'}`,
      wardUid: row.wardUid || null,
      ward: row.wardNumber || 'Unassigned',
      corporationName: row.corporationName || 'Unassigned',
      category: row.category,
      location: primaryLandmark,
      reportCount: row.count,
      distinctReporterCount: row.distinctReporterCount,
      reportIds: row.reportIds || [],
      ticketNumbers: (row.ticketNumbers || []).filter(Boolean),
      coordinates: {
        latitude: typeof row.avgLat === 'number' ? Number(row.avgLat.toFixed(6)) : null,
        longitude: typeof row.avgLng === 'number' ? Number(row.avgLng.toFixed(6)) : null
      },
      latestReportedAt: row.latestAt
    };
  });

  return {
    items,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit))
    }
  };
};

module.exports = {
  getOverviewAnalytics,
  getWardAnalytics,
  getTrendAnalytics,
  getDepartmentSlaAnalytics,
  getBlindSpotClusters,
  resolveAnalyticsScope
};
