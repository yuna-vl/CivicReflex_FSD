/**
 * src/modules/departments/directorate.service.js
 *
 * Purpose:
 * Service layer for querying, filtering, inspecting, verifying, and importing
 * official Greater Bengaluru Authority (GBA) and Five City Corporations officer records.
 */

const GovernmentOfficer = require('./governmentOfficer.model');
const OfficerAssignment = require('./officerAssignment.model');
const DirectorateImportLog = require('./directorateImportLog.model');
const Department = require('./department.model');
const ApiError = require('../../utils/ApiError');
const { requireAudit } = require('../audit/audit.service');
const { runDirectorateImport } = require('./directorateImporter');

const escapeRegex = (str) => String(str || '').replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&');

/**
 * Lists government officers and their assignments with filtering, search, and pagination.
 */
const listDirectorateOfficers = async (queryParams = {}) => {
  const {
    administrativeLevel,
    corporation,
    zone,
    departmentId,
    verificationState,
    hasConflict,
    q,
    page: rawPage,
    limit: rawLimit
  } = queryParams;

  const page = parseInt(rawPage, 10) > 0 ? parseInt(rawPage, 10) : 1;
  const limit = parseInt(rawLimit, 10) > 0 ? Math.min(parseInt(rawLimit, 10), 100) : 25;
  const skip = (page - 1) * limit;

  // Build assignment filter first if corporation, zone, or departmentId is specified
  const assignmentFilter = { isActive: true };
  if (typeof administrativeLevel === 'string' && administrativeLevel.trim()) {
    assignmentFilter.administrativeLevel = administrativeLevel.trim();
  }
  if (typeof corporation === 'string' && corporation.trim()) {
    assignmentFilter.corporationAsPublished = corporation.trim();
  }
  if (typeof zone === 'string' && zone.trim()) {
    assignmentFilter.zoneAsPublished = zone.trim();
  }
  if (typeof departmentId === 'string' && departmentId.trim()) {
    assignmentFilter.departmentId = departmentId.trim();
  }

  const officerFilter = { isActive: true };
  if (typeof verificationState === 'string' && verificationState.trim()) {
    officerFilter.verificationState = verificationState.trim();
  }
  if (hasConflict === 'true') {
    officerFilter.$or = [
      { verificationState: 'conflict_flagged' },
      { conflictGroupKey: { $ne: null } },
      { dataQualityFlags: { $in: ['invalid_email_syntax', 'non_10_digit_phone', 'shared_phone_number'] } }
    ];
  }

  if (typeof q === 'string' && q.trim()) {
    const regex = new RegExp(escapeRegex(q.trim()), 'i');
    const searchOr = [
      { nameAsPublished: regex },
      { designationAsPublished: regex },
      { phoneAsPublished: regex },
      { emailAsPublished: regex },
      { officerUid: regex }
    ];
    if (officerFilter.$or) {
      officerFilter.$and = [{ $or: officerFilter.$or }, { $or: searchOr }];
      delete officerFilter.$or;
    } else {
      officerFilter.$or = searchOr;
    }
  }

  // If assignment-level filters are active, constrain officerIds
  const hasAssignmentConstraint =
    Boolean(administrativeLevel?.trim()) ||
    Boolean(corporation?.trim()) ||
    Boolean(zone?.trim()) ||
    Boolean(departmentId?.trim());

  if (hasAssignmentConstraint) {
    const matchingOfficerIds = await OfficerAssignment.distinct('officerId', assignmentFilter);
    officerFilter._id = { $in: matchingOfficerIds };
  }

  const [officers, total, lastImport, distinctCorps, distinctZones] = await Promise.all([
    GovernmentOfficer.find(officerFilter)
      .sort({ administrativeLevel: 1, 'source.serialNo': 1, nameAsPublished: 1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    GovernmentOfficer.countDocuments(officerFilter),
    DirectorateImportLog.findOne({ mode: 'apply' }).sort({ createdAt: -1 }).lean(),
    OfficerAssignment.distinct('corporationAsPublished', { isActive: true }),
    OfficerAssignment.distinct('zoneAsPublished', { isActive: true })
  ]);

  const officerIds = officers.map((o) => o._id);
  const assignments = await OfficerAssignment.find({ officerId: { $in: officerIds }, isActive: true })
    .populate('departmentId', 'name code')
    .sort({ 'source.rowNumber': 1 })
    .lean();

  const assignmentsByOfficer = new Map();
  assignments.forEach((a) => {
    const key = String(a.officerId);
    if (!assignmentsByOfficer.has(key)) assignmentsByOfficer.set(key, []);
    assignmentsByOfficer.get(key).push(a);
  });

  const items = officers.map((o) => ({
    ...o,
    id: o._id,
    assignments: assignmentsByOfficer.get(String(o._id)) || []
  }));

  return {
    items,
    page,
    limit,
    total,
    facets: {
      corporations: distinctCorps.sort(),
      zones: distinctZones.sort(),
      administrativeLevels: ['GBA Head Office', 'City Corporation', 'Zone']
    },
    lastImport: lastImport
      ? {
          importId: lastImport.importId,
          asOfDate: lastImport.asOfDate,
          importedAt: lastImport.createdAt,
          summary: lastImport.summary
        }
      : null
  };
};

/**
 * Retrieves full detail for a single GovernmentOfficer including assignments and conflict peers.
 */
const getDirectorateOfficerDetail = async (officerUid) => {
  const officer = await GovernmentOfficer.findOne({ officerUid }).lean();
  if (!officer) {
    throw new ApiError(404, `Government officer '${officerUid}' not found`);
  }

  const [assignments, conflictPeers] = await Promise.all([
    OfficerAssignment.find({ officerId: officer._id, isActive: true })
      .populate('departmentId', 'name code')
      .lean(),
    officer.conflictGroupKey
      ? GovernmentOfficer.find({
          conflictGroupKey: officer.conflictGroupKey,
          officerUid: { $ne: officer.officerUid }
        })
          .select('officerUid nameAsPublished designationAsPublished phoneAsPublished administrativeLevel source')
          .lean()
      : Promise.resolve([])
  ]);

  return {
    ...officer,
    id: officer._id,
    assignments,
    conflictPeers
  };
};

/**
 * Marks a GovernmentOfficer record as manually verified or updates verification notes (admin only).
 */
const verifyDirectorateOfficer = async (officerUid, payload, actor) => {
  const officer = await GovernmentOfficer.findOne({ officerUid });
  if (!officer) {
    throw new ApiError(404, `Government officer '${officerUid}' not found`);
  }

  const previousState = officer.verificationState;
  officer.verificationState = payload.verificationState || 'verified';
  officer.verificationStatus =
    payload.verificationStatus ||
    `Verified by ${actor.name} on ${new Date().toISOString().slice(0, 10)}`;
  officer.manuallyVerified = true;
  officer.lastVerifiedAt = new Date();
  await officer.save();

  await requireAudit({
    action: 'DIRECTORATE_OFFICER_VERIFIED',
    relatedRecord: officer.officerUid,
    user: `${actor.name} (${actor.userCode})`,
    role: actor.role,
    description: `Updated verification state for '${officer.nameAsPublished}' (${officer.officerUid}) from '${previousState}' to '${officer.verificationState}'.`
  });

  return officer;
};

/**
 * Explicitly links or unlinks an OfficerAssignment to a CivicReflex Department (admin only).
 */
const linkAssignmentToDepartment = async (assignmentKey, departmentId, actor) => {
  const assignment = await OfficerAssignment.findOne({ assignmentKey });
  if (!assignment) {
    throw new ApiError(404, `Officer assignment '${assignmentKey}' not found`);
  }

  let dept = null;
  if (departmentId) {
    dept = await Department.findById(departmentId);
    if (!dept) {
      throw new ApiError(404, `Department '${departmentId}' not found`);
    }
  }

  assignment.departmentId = dept ? dept._id : null;
  assignment.manuallyVerified = true;
  await assignment.save();

  await requireAudit({
    action: dept ? 'DIRECTORATE_ASSIGNMENT_LINKED' : 'DIRECTORATE_ASSIGNMENT_UNLINKED',
    relatedRecord: assignmentKey,
    user: `${actor.name} (${actor.userCode})`,
    role: actor.role,
    description: dept
      ? `Linked assignment ${assignmentKey} (${assignment.roleAsPublished}) to department ${dept.name} (${dept.code}).`
      : `Unlinked department from assignment ${assignmentKey}.`
  });

  return assignment;
};

/**
 * Lists recent directorate import logs.
 */
const getDirectorateImportLogs = async () => {
  return DirectorateImportLog.find().sort({ createdAt: -1 }).limit(20).lean();
};

/**
 * Runs the CSV importer via Admin API (dry-run by default).
 */
const executeDirectorateImport = async ({ mode = 'dry-run', actor }) => {
  return runDirectorateImport({
    mode,
    executedBy: `${actor.name} (${actor.userCode})`,
    actor
  });
};

module.exports = {
  listDirectorateOfficers,
  getDirectorateOfficerDetail,
  verifyDirectorateOfficer,
  linkAssignmentToDepartment,
  getDirectorateImportLogs,
  executeDirectorateImport
};
