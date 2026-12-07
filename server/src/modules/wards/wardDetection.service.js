/**
 * src/modules/wards/wardDetection.service.js
 *
 * Purpose:
 * Server-authoritative GPS-to-ward boundary detection using MongoDB $geoIntersects
 * against imported GBA WGS84 Polygon/MultiPolygon ward boundaries.
 */

const Ward = require('./ward.model');
const ApiError = require('../../utils/ApiError');

/**
 * Validates latitude and longitude and detects the matching GBA ward via $geoIntersects.
 * Never trusts client-supplied ward or corporation metadata.
 *
 * @param {number} latitude
 * @param {number} longitude
 * @returns {Promise<object>}
 */
const detectWardByCoordinates = async (latitude, longitude) => {
  const lat = Number(latitude);
  const lng = Number(longitude);

  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
    throw new ApiError(400, 'Invalid GPS coordinates. Latitude must be [-90, 90] and longitude [-180, 180].');
  }

  const matches = await Ward.find({
    isSeed: { $ne: true },
    geometry: {
      $geoIntersects: {
        $geometry: {
          type: 'Point',
          coordinates: [lng, lat]
        }
      }
    }
  })
    .select(
      'wardUid wardNo wardNumber wardName wardNameKn corporationId corporationCode corporationName corporationNameKn division subdivision status'
    )
    .lean();

  if (matches.length === 0) {
    return {
      assigned: false,
      wardAssignmentStatus: 'unassigned',
      wardUid: null,
      wardNo: null,
      wardNumber: 'Unassigned',
      wardName: 'Unassigned',
      wardNameKn: null,
      corporationId: null,
      corporationCode: null,
      corporationName: 'Unassigned',
      division: null,
      subdivision: null,
      message: 'Location falls outside Greater Bengaluru Authority mapped ward boundaries.'
    };
  }

  if (matches.length > 1) {
    return {
      assigned: false,
      wardAssignmentStatus: 'ambiguous',
      wardUid: null,
      wardNo: null,
      wardNumber: 'Unassigned',
      wardName: 'Unassigned (Boundary Overlap)',
      wardNameKn: null,
      corporationId: null,
      corporationCode: null,
      corporationName: 'Unassigned',
      division: null,
      subdivision: null,
      candidates: matches.map((w) => ({
        wardUid: w.wardUid,
        wardNumber: w.wardNumber,
        wardName: w.wardName,
        corporationId: w.corporationId,
        corporationName: w.corporationName
      })),
      message: 'Coordinates match multiple ward boundaries; marked as Unassigned for administrative verification.'
    };
  }

  const w = matches[0];
  return {
    assigned: true,
    wardAssignmentStatus: 'assigned',
    wardUid: w.wardUid,
    wardNo: w.wardNo,
    wardNumber: w.wardNumber,
    wardName: w.wardName,
    wardNameKn: w.wardNameKn || null,
    corporationId: w.corporationId,
    corporationCode: w.corporationCode,
    corporationName: w.corporationName,
    division: w.division?.name || null,
    subdivision: w.subdivision?.name || null,
    message: `Detected ${w.wardName} (Ward ${w.wardNumber}), ${w.corporationName}`
  };
};

module.exports = {
  detectWardByCoordinates
};
