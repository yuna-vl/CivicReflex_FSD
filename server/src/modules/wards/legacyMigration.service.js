/**
 * src/modules/wards/legacyMigration.service.js
 *
 * Purpose:
 * Safely migrates pre-GBA reports and tickets without inventing BBMP-to-GBA mappings.
 * - Preserves previous ward string in `legacyWard`.
 * - Re-derives GBA ward ONLY when valid GPS coordinates exist via $geoIntersects.
 * - Marks records without valid GPS or outside GBA boundaries as `Unassigned`.
 * - Preserves report history, ticket history, and citizen data; logs audit trail.
 */

const Report = require('../reports/report.model');
const Ticket = require('../tickets/ticket.model');
const { detectWardByCoordinates } = require('./wardDetection.service');
const { logAudit } = require('../audit/audit.service');

const isGbaWardUid = (uid) => typeof uid === 'string' && /^GBA-\d+-\d{3}$/.test(uid);

const extractCoords = (report) => {
  if (
    report.geo &&
    Array.isArray(report.geo.coordinates) &&
    report.geo.coordinates.length >= 2 &&
    typeof report.geo.coordinates[0] === 'number' &&
    typeof report.geo.coordinates[1] === 'number'
  ) {
    return { lng: report.geo.coordinates[0], lat: report.geo.coordinates[1] };
  }
  if (typeof report.latitude === 'number' && typeof report.longitude === 'number') {
    return { lng: report.longitude, lat: report.latitude };
  }
  return null;
};

/**
 * Runs dry-run or live migration for legacy reports and tickets.
 */
const migrateLegacyRecords = async ({ apply = false, executedBy = 'Legacy Migration' } = {}) => {
  const legacyReports = await Report.find({
    $and: [
      { $or: [{ wardUid: null }, { wardUid: { $exists: false } }] },
      { $or: [{ migratedAt: null }, { migratedAt: { $exists: false } }] }
    ]
  }).lean();

  const summary = {
    mode: apply ? 'apply' : 'dry-run',
    reportsScanned: legacyReports.length,
    reportsGpsAssigned: 0,
    reportsUnassigned: 0,
    reportsAmbiguous: 0,
    ticketsUpdated: 0
  };

  const now = new Date();
  const reportResultById = new Map();

  for (const r of legacyReports) {
    const coords = extractCoords(r);
    let detected = {
      wardUid: null,
      wardNumber: 'Unassigned',
      corporationId: null,
      corporationName: 'Unassigned',
      division: null,
      subdivision: null,
      wardAssignmentStatus: 'unassigned'
    };

    if (coords) {
      try {
        const res = await detectWardByCoordinates(coords.lat, coords.lng);
        detected = {
          wardUid: res.wardUid,
          wardNumber: res.wardNumber,
          corporationId: res.corporationId,
          corporationName: res.corporationName,
          division: res.division,
          subdivision: res.subdivision,
          wardAssignmentStatus: res.wardAssignmentStatus
        };
      } catch {
        // Invalid coordinates -> leave Unassigned
      }
    }

    if (detected.wardAssignmentStatus === 'assigned') summary.reportsGpsAssigned += 1;
    else if (detected.wardAssignmentStatus === 'ambiguous') summary.reportsAmbiguous += 1;
    else summary.reportsUnassigned += 1;

    const preservedLegacy =
      r.legacyWard || (!isGbaWardUid(r.wardUid) && r.wardNumber ? r.wardNumber : null);

    reportResultById.set(r.reportId, { ...detected, legacyWard: preservedLegacy });

    if (apply) {
      await Report.updateOne(
        { _id: r._id },
        {
          $set: {
            legacyWard: preservedLegacy,
            wardUid: detected.wardUid,
            wardNumber: detected.wardNumber,
            corporationId: detected.corporationId,
            corporationName: detected.corporationName,
            division: detected.division,
            subdivision: detected.subdivision,
            wardAssignmentStatus: detected.wardAssignmentStatus,
            migratedAt: now
          },
          $push: {
            actionsTaken: {
              timestamp: now,
              action:
                detected.wardAssignmentStatus === 'assigned'
                  ? `GBA migration: GPS-assigned to ${detected.wardUid} (${detected.corporationName}); legacy ward '${preservedLegacy || 'N/A'}' preserved`
                  : `GBA migration: Marked Unassigned (${detected.wardAssignmentStatus}); legacy ward '${preservedLegacy || 'N/A'}' preserved`
            }
          }
        }
      );
    }
  }

  // Migrate legacy tickets without GBA wardUid and not yet migrated
  const legacyTickets = await Ticket.find({
    $and: [
      { $or: [{ wardUid: null }, { wardUid: { $exists: false } }] },
      { $or: [{ migratedAt: null }, { migratedAt: { $exists: false } }] }
    ]
  }).lean();

  for (const t of legacyTickets) {
    const primaryReportId = Array.isArray(t.reportIds) ? t.reportIds[0] : null;
    let mapped = primaryReportId ? reportResultById.get(primaryReportId) : null;

    if (!mapped && primaryReportId) {
      const linked = await Report.findOne({ reportId: primaryReportId }).lean();
      if (linked) {
        mapped = {
          wardUid: linked.wardUid || null,
          wardNumber: linked.wardNumber || 'Unassigned',
          corporationId: linked.corporationId ?? null,
          corporationName: linked.corporationName || 'Unassigned',
          division: linked.division || null,
          subdivision: linked.subdivision || null,
          wardAssignmentStatus: linked.wardAssignmentStatus || 'unassigned'
        };
      }
    }

    if (!mapped) {
      mapped = {
        wardUid: null,
        wardNumber: 'Unassigned',
        corporationId: null,
        corporationName: 'Unassigned',
        division: null,
        subdivision: null,
        wardAssignmentStatus: 'unassigned'
      };
    }

    const preservedLegacy = t.legacyWard || t.ward || null;
    summary.ticketsUpdated += 1;

    if (apply) {
      await Ticket.updateOne(
        { _id: t._id },
        {
          $set: {
            legacyWard: preservedLegacy,
            ward: mapped.wardNumber,
            wardUid: mapped.wardUid,
            corporationId: mapped.corporationId,
            corporationName: mapped.corporationName,
            division: mapped.division,
            subdivision: mapped.subdivision,
            wardAssignmentStatus: mapped.wardAssignmentStatus,
            migratedAt: now
          }
        }
      );
    }
  }

  if (apply) {
    await logAudit({
      action: 'GBA_LEGACY_MIGRATION',
      relatedRecord: 'Reports & Tickets',
      user: executedBy,
      role: 'admin',
      description: `Migrated ${summary.reportsScanned} reports (${summary.reportsGpsAssigned} GPS-assigned, ${summary.reportsUnassigned} unassigned, ${summary.reportsAmbiguous} ambiguous) and ${summary.ticketsUpdated} tickets.`
    });
  }

  return summary;
};

module.exports = {
  migrateLegacyRecords
};
