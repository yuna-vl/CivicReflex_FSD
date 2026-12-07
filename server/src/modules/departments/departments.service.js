/**
 * src/modules/departments/departments.service.js
 *
 * Purpose:
 * Business logic layer for Municipal Departments.
 * Computes live CivicReflex operational metrics (engineers, active cases, SLA compliance)
 * via MongoDB aggregation pipelines rather than hardcoded demo values.
 */

const Department = require('./department.model');
const User = require('../users/user.model');
const Report = require('../reports/report.model');
const Ticket = require('../tickets/ticket.model');
const Category = require('../categories/category.model');
const ApiError = require('../../utils/ApiError');
const { requireAudit } = require('../audit/audit.service');
const { nodeEnv } = require('../../config/env');

const ACTIVE_REPORT_STATUSES = [
  'Reported',
  'Verified',
  'Under Review',
  'Assigned',
  'In Progress',
  'Reopened - Under Investigation',
  'Escalated',
  'Clarification Requested'
];

const RESOLVED_REPORT_STATUSES = ['Resolved', 'Citizen-Confirmed'];
const EXCLUDED_SLA_STATUSES = ['Rejected by Moderation', 'Duplicate'];

/**
 * Computes live operational metrics for all departments in O(1) aggregation queries
 * (no N+1 queries).
 */
const computeDepartmentMetricsMap = async () => {
  const now = new Date();
  const userFilter = {
    role: 'field_officer',
    accountStatus: 'Active'
  };
  if (nodeEnv === 'production') {
    userFilter.isSeed = { $ne: true };
  }

  const reportMatchBase = {};
  if (nodeEnv === 'production') {
    reportMatchBase.isSeed = { $ne: true };
  }

  const [engineerAgg, reportAgg] = await Promise.all([
    User.aggregate([
      { $match: { ...userFilter, department: { $exists: true, $nin: ['', null, 'N/A'] } } },
      { $group: { _id: '$department', count: { $sum: 1 } } }
    ]),
    Report.aggregate([
      { $match: { ...reportMatchBase, assignedDepartment: { $exists: true, $nin: ['', null, 'Unassigned'] } } },
      {
        $group: {
          _id: '$assignedDepartment',
          activeCases: {
            $sum: {
              $cond: [{ $in: ['$status', ACTIVE_REPORT_STATUSES] }, 1, 0]
            }
          },
          slaEligible: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $not: [{ $in: ['$status', EXCLUDED_SLA_STATUSES] }] },
                    { $ne: ['$slaTargetDate', null] },
                    { $ifNull: ['$slaTargetDate', false] }
                  ]
                },
                1,
                0
              ]
            }
          },
          slaWithinTarget: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $not: [{ $in: ['$status', EXCLUDED_SLA_STATUSES] }] },
                    { $ne: ['$slaTargetDate', null] },
                    { $ifNull: ['$slaTargetDate', false] },
                    {
                      $cond: [
                        { $in: ['$status', RESOLVED_REPORT_STATUSES] },
                        { $lte: ['$updatedAt', '$slaTargetDate'] },
                        { $lte: [now, '$slaTargetDate'] }
                      ]
                    }
                  ]
                },
                1,
                0
              ]
            }
          }
        }
      }
    ])
  ]);

  const engineersByDept = new Map(engineerAgg.map((e) => [e._id, e.count]));
  const reportsByDept = new Map(reportAgg.map((r) => [r._id, r]));

  return { engineersByDept, reportsByDept };
};

/**
 * Formats a department document with live operational metrics and strict positive
 * verification masking: nodal officer, contact email, and budget are exposed
 * ONLY when dept.verificationStatus === 'verified'.
 */
const formatDepartmentWithMetrics = (deptDoc, metricsMap) => {
  const dept = typeof deptDoc.toObject === 'function' ? deptDoc.toObject() : { ...deptDoc };
  const effectiveVerificationStatus = dept.verificationStatus || 'awaiting_verification';
  const isVerified = effectiveVerificationStatus === 'verified';
  const isDemoUnverified = dept.isSeed === true || effectiveVerificationStatus === 'demo_unverified';

  const engineersCount = metricsMap.engineersByDept.get(dept.name) ?? 0;
  const reportStats = metricsMap.reportsByDept.get(dept.name);
  const activeCases = reportStats ? reportStats.activeCases : 0;
  const slaEligible = reportStats ? reportStats.slaEligible : 0;
  const slaWithinTarget = reportStats ? reportStats.slaWithinTarget : 0;
  const slaComplianceRate =
    slaEligible > 0 ? Number(((slaWithinTarget / slaEligible) * 100).toFixed(1)) : null;

  const verifiedBudget =
    isVerified && dept.budgetAllocation && dept.budgetAllocation.amount
      ? dept.budgetAllocation
      : null;

  const verifiedNodalOfficer =
    isVerified && dept.nodalOfficerId && typeof dept.nodalOfficerId === 'object'
      ? {
          id: dept.nodalOfficerId._id || dept.nodalOfficerId.id,
          officerUid: dept.nodalOfficerId.officerUid,
          name: dept.nodalOfficerId.nameAsPublished,
          designation: dept.nodalOfficerId.designationAsPublished
        }
      : null;

  const officialContactEmail = isVerified
    ? dept.departmentContact?.email || dept.contactEmail || null
    : null;

  return {
    ...dept,
    id: dept.id || dept._id,
    verificationStatus: effectiveVerificationStatus,
    // Dynamic operational metrics
    engineersCount,
    officerCount: engineersCount,
    activeCases,
    activeComplaints: activeCases,
    slaEligibleCases: slaEligible,
    slaComplianceRate,
    // Official / verified fields (strictly null unless verificationStatus === 'verified')
    nodalOfficer: isVerified
      ? verifiedNodalOfficer
        ? verifiedNodalOfficer.name
        : dept.nodalOfficer || null
      : null,
    nodalOfficerDetails: verifiedNodalOfficer,
    contactEmail: officialContactEmail,
    budgetAllocation: verifiedBudget,
    budgetAllocated: verifiedBudget ? verifiedBudget.amount : null,
    isDemoUnverified
  };
};

/**
 * Retrieves departments with optional filtering, search, pagination, and live metrics.
 */
const getAllDepartments = async (queryParams = {}) => {
  const {
    q,
    administrativeScope,
    verificationStatus,
    includeInactive = 'false',
    page,
    limit
  } = queryParams;

  const filter = {};
  if (includeInactive !== 'true') {
    filter.isActive = { $ne: false };
  }
  if (typeof administrativeScope === 'string' && administrativeScope.trim()) {
    filter.administrativeScope = administrativeScope.trim();
  }
  if (typeof verificationStatus === 'string' && verificationStatus.trim()) {
    filter.verificationStatus = verificationStatus.trim();
  }
  if (typeof q === 'string' && q.trim()) {
    const regex = new RegExp(q.trim().replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&'), 'i');
    filter.$or = [
      { name: regex },
      { code: regex },
      { corporationName: regex },
      { description: regex }
    ];
  }

  let query = Department.find(filter)
    .populate('nodalOfficerId', 'officerUid nameAsPublished designationAsPublished')
    .sort({ name: 1 });

  if (page || limit) {
    const p = parseInt(page, 10) > 0 ? parseInt(page, 10) : 1;
    const l = parseInt(limit, 10) > 0 ? Math.min(parseInt(limit, 10), 100) : 25;
    query = query.skip((p - 1) * l).limit(l);
  }

  const [departments, metricsMap] = await Promise.all([
    query,
    computeDepartmentMetricsMap()
  ]);

  return departments.map((d) => formatDepartmentWithMetrics(d, metricsMap));
};

/**
 * Retrieves a single department by its unique code with live metrics.
 */
const getDepartmentByCode = async (code) => {
  const department = await Department.findOne({ code: String(code || '').toUpperCase() })
    .populate('nodalOfficerId', 'officerUid nameAsPublished designationAsPublished');
  if (!department) {
    throw new ApiError(404, `Department with code '${code}' not found`);
  }
  const metricsMap = await computeDepartmentMetricsMap();
  return formatDepartmentWithMetrics(department, metricsMap);
};

/**
 * Creates a new department (admin only).
 */
const createDepartment = async (departmentData, actor = null) => {
  const normalizedCode = departmentData.code.toUpperCase();
  const existing = await Department.findOne({ code: normalizedCode });
  if (existing) {
    throw new ApiError(409, `Department with code '${departmentData.code}' already exists`);
  }

  const department = new Department({
    name: departmentData.name,
    code: normalizedCode,
    description: departmentData.description || '',
    administrativeScope: departmentData.administrativeScope || 'CivicReflex Operational',
    corporationName: departmentData.corporationName || '',
    parentAuthority: departmentData.parentAuthority || 'Greater Bengaluru Authority',
    applicableZones: departmentData.applicableZones || [],
    officialWebsite: departmentData.officialWebsite || '',
    departmentContact: departmentData.departmentContact || {
      email: departmentData.contactEmail || '',
      phone: ''
    },
    budgetAllocation: departmentData.budgetAllocation || undefined,
    source: departmentData.source || undefined,
    verificationStatus: departmentData.verificationStatus || 'awaiting_verification',
    isActive: true
  });

  const saved = await department.save();

  if (actor) {
    await requireAudit({
      action: 'DEPARTMENT_CREATED',
      relatedRecord: saved.code,
      user: `${actor.name} (${actor.userCode})`,
      role: actor.role,
      description: `Created department '${saved.name}' (${saved.code})`
    });
  }

  const metricsMap = await computeDepartmentMetricsMap();
  return formatDepartmentWithMetrics(saved, metricsMap);
};

/**
 * Safely deactivates a department instead of hard-deleting it so existing
 * reports, tickets, categories, and user references are never orphaned.
 */
const deactivateDepartment = async (code, { reason = '', actor = null } = {}) => {
  const normalizedCode = String(code || '').trim().toUpperCase();
  const dept = await Department.findOne({ code: normalizedCode });
  if (!dept) {
    throw new ApiError(404, `Department with code '${normalizedCode}' not found`);
  }

  const [linkedReports, linkedTickets, linkedCategories] = await Promise.all([
    Report.countDocuments({ assignedDepartment: dept.name, status: { $in: ACTIVE_REPORT_STATUSES } }),
    Ticket.countDocuments({ 'assignedAuthority.department': dept.name, currentStatus: { $nin: ['Resolved', 'Citizen-Confirmed', 'Rejected by Moderation'] } }),
    Category.countDocuments({ department: dept.name, status: 'Active' })
  ]);

  dept.isActive = false;
  dept.deactivatedAt = new Date();
  dept.deactivatedReason = reason || 'Deactivated by System Administrator';
  await dept.save();

  if (actor) {
    await requireAudit({
      action: 'DEPARTMENT_DEACTIVATED',
      relatedRecord: dept.code,
      user: `${actor.name} (${actor.userCode})`,
      role: actor.role,
      description: `Safely deactivated department '${dept.name}' (${dept.code}). Linked active references preserved (reports: ${linkedReports}, tickets: ${linkedTickets}, categories: ${linkedCategories}).`
    });
  }

  return {
    department: dept,
    preservedReferences: {
      activeReports: linkedReports,
      activeTickets: linkedTickets,
      activeCategories: linkedCategories
    }
  };
};

module.exports = {
  ACTIVE_REPORT_STATUSES,
  RESOLVED_REPORT_STATUSES,
  EXCLUDED_SLA_STATUSES,
  computeDepartmentMetricsMap,
  formatDepartmentWithMetrics,
  getAllDepartments,
  getDepartmentByCode,
  createDepartment,
  deactivateDepartment
};
