/**
 * src/modules/wards/gbaImporter.js
 *
 * Purpose:
 * Parses, validates, diffs (dry-run), applies (idempotent upsert), and rolls back
 * Greater Bengaluru Authority (GBA) 369-ward KML datasets.
 *
 * Safety Guarantees:
 * - Validates every record & GeoJSON Polygon/MultiPolygon before any DB write.
 * - Upserts exclusively by stable compound identity (wardUid = GBA-<corpId>-<wardNo>).
 * - Never overwrites operational fields (assignedAuthority, fieldOfficers, status) on existing wards.
 * - Never silently deletes existing wards; requires explicit confirmation for ambiguous/destructive diffs.
 * - Stores pre-import snapshot in WardImportLog for full rollback.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Ward = require('./ward.model');
const WardImportLog = require('./wardImportLog.model');
const { isValidGeoJsonGeometry } = Ward;

const DEFAULT_KML_PATH = path.resolve(__dirname, '../../data/gba/gba-369-wards-december-2025.kml');

const CORPORATION_FULL_NAMES = {
  1: 'Bengaluru Central City Corporation',
  2: 'Bengaluru North City Corporation',
  3: 'Bengaluru East City Corporation',
  4: 'Bengaluru South City Corporation',
  5: 'Bengaluru West City Corporation'
};

// Documented official source discrepancies between Dec 2025 KML and Gazetted Notifications/Corrigendums.
// Original KML values are preserved; these records are flagged as documented exceptions without altering wardUid or geometry.
const KNOWN_SOURCE_DISCREPANCIES = {
  'GBA-3-049': {
    hasDiscrepancy: true,
    status: 'documented_exception',
    alternateName: 'Doddakannelli Ward',
    referenceDocument: 'East Corrigendum UDD 290 BBS 2025 (01-12-2025)',
    note: 'Dec 2025 KML names East Ward 49 as Shivanasamudra Ward; 01-12-2025 East Corrigendum renamed it to Doddakannelli Ward.'
  },
  'GBA-5-019': {
    hasDiscrepancy: true,
    status: 'documented_exception',
    alternateName: 'Kengeri (19-11-2025 Notification)',
    referenceDocument: 'West Final Notification UDD 291 BBS 2025 (19-11-2025)',
    note: 'Dec 2025 KML names West Ward 19 as Shivanapalya; 19-11-2025 West Notification lists Kengeri. No West Corrigendum supplied.'
  },
  'GBA-5-020': {
    hasDiscrepancy: true,
    status: 'documented_exception',
    alternateName: 'Hemmigepura (19-11-2025 Notification)',
    referenceDocument: 'West Final Notification UDD 291 BBS 2025 (19-11-2025)',
    note: 'Dec 2025 KML names West Ward 20 as Kengeri Kote ward; 19-11-2025 West Notification lists Hemmigepura. No West Corrigendum supplied.'
  },
  'GBA-5-021': {
    hasDiscrepancy: true,
    status: 'documented_exception',
    alternateName: 'Mylasandra (19-11-2025 Notification)',
    referenceDocument: 'West Final Notification UDD 291 BBS 2025 (19-11-2025)',
    note: 'Dec 2025 KML names West Ward 21 as Kengeri; 19-11-2025 West Notification lists Mylasandra. No West Corrigendum supplied.'
  }
};

const decodeXmlEntities = (str) =>
  String(str || '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();

const parseNumberOrNull = (val) => {
  if (val === undefined || val === null || val === '') return null;
  const n = Number(val);
  return Number.isFinite(n) ? n : null;
};

const snapCoord = (val) => Math.round(val * 1e5) / 1e5;

const segmentsCross = (a, b, c, d) => {
  const ccw = (p1, p2, p3) => (p3[1] - p1[1]) * (p2[0] - p1[0]) - (p2[1] - p1[1]) * (p3[0] - p1[0]);
  const d1 = ccw(c, d, a);
  const d2 = ccw(c, d, b);
  const d3 = ccw(a, b, c);
  const d4 = ccw(a, b, d);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
};

const parseRingCoordinates = (coordText) => {
  const tokens = String(coordText || '').trim().split(/\s+/).filter(Boolean);
  const ring = [];
  for (const tok of tokens) {
    const parts = tok.split(',');
    if (parts.length < 2) continue;
    const rawLng = Number(parts[0]);
    const rawLat = Number(parts[1]);
    if (!Number.isFinite(rawLng) || !Number.isFinite(rawLat)) {
      throw new Error(`Invalid coordinate pair: ${tok}`);
    }
    const lng = snapCoord(rawLng);
    const lat = snapCoord(rawLat);
    const prev = ring[ring.length - 1];
    if (prev && prev[0] === lng && prev[1] === lat) {
      continue;
    }
    ring.push([lng, lat]);
  }
  // Remove immediate A -> B -> A retracing spikes, collinear backtracks, and short pinch-loops
  // that cause MongoDB 2dsphere duplicate-vertex or crossing-edge errors
  let cleaned = true;
  while (cleaned && ring.length > 4) {
    cleaned = false;
    // 1. Remove any repeated vertex within a short pinch-loop (j - i <= 8)
    for (let i = 0; i < ring.length - 1 && !cleaned; i += 1) {
      for (let j = i + 1; j < Math.min(ring.length - 1, i + 9); j += 1) {
        if (ring[i][0] === ring[j][0] && ring[i][1] === ring[j][1]) {
          ring.splice(i + 1, j - i);
          cleaned = true;
          break;
        }
      }
    }
    if (cleaned) continue;

    // 2. Remove short self-intersecting micro-loops where edge (i,i+1) crosses edge (j,j+1)
    for (let i = 0; i < ring.length - 3 && !cleaned; i += 1) {
      for (let j = i + 2; j < Math.min(ring.length - 1, i + 12); j += 1) {
        if (i === 0 && j === ring.length - 2) continue;
        if (segmentsCross(ring[i], ring[i + 1], ring[j], ring[j + 1])) {
          ring.splice(i + 1, j - i);
          cleaned = true;
          break;
        }
      }
    }
    if (cleaned) continue;

    // 3. Remove collinear backtracks A -> B -> C where B -> C retraces A -> B
    for (let i = 2; i < ring.length; i += 1) {
      const a = ring[i - 2];
      const b = ring[i - 1];
      const c = ring[i];
      const abx = b[0] - a[0];
      const aby = b[1] - a[1];
      const bcx = c[0] - b[0];
      const bcy = c[1] - b[1];
      const abLen = Math.hypot(abx, aby);
      const bcLen = Math.hypot(bcx, bcy);
      if (abLen > 0 && bcLen > 0) {
        const cross = Math.abs(abx * bcy - aby * bcx) / (abLen * bcLen);
        const dot = (abx * bcx + aby * bcy) / (abLen * bcLen);
        if (cross < 1e-4 && dot < -0.999) {
          ring.splice(i - 1, 1);
          cleaned = true;
          break;
        }
      }
    }
  }
  if (ring.length >= 3) {
    const first = ring[0];
    const last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) {
      ring.push([first[0], first[1]]);
    }
  }
  return ring;
};

const extractPolygonRings = (polygonXml) => {
  const rings = [];
  const outerMatch = polygonXml.match(/<outerBoundaryIs>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>[\s\S]*?<\/outerBoundaryIs>/i);
  if (!outerMatch) {
    throw new Error('Polygon missing outerBoundaryIs coordinates');
  }
  rings.push(parseRingCoordinates(outerMatch[1]));

  const innerRegex = /<innerBoundaryIs>[\s\S]*?<coordinates>([\s\S]*?)<\/coordinates>[\s\S]*?<\/innerBoundaryIs>/gi;
  let innerMatch;
  while ((innerMatch = innerRegex.exec(polygonXml)) !== null) {
    rings.push(parseRingCoordinates(innerMatch[1]));
  }
  return rings;
};

const computeBboxAndCentroid = (geometry) => {
  let minLng = Infinity;
  let minLat = Infinity;
  let maxLng = -Infinity;
  let maxLat = -Infinity;

  const visitRing = (ring) => {
    for (const [lng, lat] of ring) {
      if (lng < minLng) minLng = lng;
      if (lat < minLat) minLat = lat;
      if (lng > maxLng) maxLng = lng;
      if (lat > maxLat) maxLat = lat;
    }
  };

  if (geometry.type === 'Polygon') {
    geometry.coordinates.forEach(visitRing);
  } else if (geometry.type === 'MultiPolygon') {
    geometry.coordinates.forEach((poly) => poly.forEach(visitRing));
  }

  return {
    bbox: [minLng, minLat, maxLng, maxLat],
    centroid: {
      type: 'Point',
      coordinates: [
        Number(((minLng + maxLng) / 2).toFixed(6)),
        Number(((minLat + maxLat) / 2).toFixed(6))
      ]
    }
  };
};

/**
 * Parses a GBA KML file into normalized, validated ward records.
 */
const parseGbaKml = (kmlPath = DEFAULT_KML_PATH, meta = {}) => {
  const xml = fs.readFileSync(kmlPath, 'utf8');
  const placemarkRegex = /<Placemark\b[^>]*>([\s\S]*?)<\/Placemark>/gi;
  const simpleDataRegex = /<SimpleData\s+name="([^"]+)">([\s\S]*?)<\/SimpleData>/gi;
  const polygonRegex = /<Polygon\b[^>]*>([\s\S]*?)<\/Polygon>/gi;

  const sourceDataset = meta.sourceDataset || 'GBA 369 Wards Final Delimitation KML';
  const sourceVersion = meta.sourceVersion || '2025-12-01';
  const effectiveDate = meta.effectiveDate ? new Date(meta.effectiveDate) : new Date('2025-12-01T00:00:00.000Z');

  const records = [];
  const seenUids = new Set();
  const seenCompound = new Set();

  let pmMatch;
  while ((pmMatch = placemarkRegex.exec(xml)) !== null) {
    const block = pmMatch[1];
    const attrs = {};
    let sdMatch;
    simpleDataRegex.lastIndex = 0;
    while ((sdMatch = simpleDataRegex.exec(block)) !== null) {
      attrs[sdMatch[1]] = decodeXmlEntities(sdMatch[2]);
    }

    const corporationId = parseNumberOrNull(attrs.corporation_id);
    const wardNo = parseNumberOrNull(attrs.ward_id);
    if (!corporationId || !wardNo) {
      throw new Error(`Missing corporation_id or ward_id in Placemark (${attrs.id || 'unknown'})`);
    }

    const wardUid = `GBA-${corporationId}-${String(wardNo).padStart(3, '0')}`;
    const compoundKey = `${corporationId}:${wardNo}`;
    if (seenUids.has(wardUid) || seenCompound.has(compoundKey)) {
      throw new Error(`Duplicate ward identifier detected: ${wardUid}`);
    }
    seenUids.add(wardUid);
    seenCompound.add(compoundKey);

    const polys = [];
    let polyMatch;
    polygonRegex.lastIndex = 0;
    while ((polyMatch = polygonRegex.exec(block)) !== null) {
      polys.push(extractPolygonRings(polyMatch[1]));
    }
    if (polys.length === 0) {
      throw new Error(`No Polygon geometry found for ${wardUid}`);
    }

    const geometry =
      polys.length === 1
        ? { type: 'Polygon', coordinates: polys[0] }
        : { type: 'MultiPolygon', coordinates: polys };

    if (!isValidGeoJsonGeometry(geometry)) {
      throw new Error(`Invalid GeoJSON geometry for ${wardUid}`);
    }

    const geometryHash = crypto
      .createHash('sha256')
      .update(JSON.stringify(geometry))
      .digest('hex');

    const { bbox, centroid } = computeBboxAndCentroid(geometry);
    const corporationCode = attrs.Corporation || '';
    const corporationName = CORPORATION_FULL_NAMES[corporationId] || corporationCode;

    records.push({
      wardUid,
      corporationId,
      corporationCode,
      corporationName,
      corporationNameKn: attrs.corporation_kn || '',
      wardNo,
      wardNumber: String(wardNo),
      wardName: attrs.ward_name || '',
      wardNameKn: attrs.ward_name_kn || '',
      displayLabel: attrs.Ward_Name || `${wardNo} - ${attrs.ward_name || ''}`,
      geometry,
      bbox,
      centroid,
      geometryHash,
      populationCensusYear: 2011,
      population: {
        total: parseNumberOrNull(attrs.TOT_P),
        male: parseNumberOrNull(attrs.TOT_M),
        female: parseNumberOrNull(attrs.TOT_F),
        scTotal: parseNumberOrNull(attrs.SC_P),
        scMale: parseNumberOrNull(attrs.SC_M),
        scFemale: parseNumberOrNull(attrs.SC_F),
        stTotal: parseNumberOrNull(attrs.ST_P),
        stMale: parseNumberOrNull(attrs.ST_M),
        stFemale: parseNumberOrNull(attrs.ST_F)
      },
      assemblyConstituency: {
        no: parseNumberOrNull(attrs.ac_no),
        name: attrs.ac || '',
        nameKn: attrs.ac_kn || '',
        label: attrs.Assembly || ''
      },
      division: {
        code: attrs.RO_Code || '',
        name: attrs.RO_Division || ''
      },
      subdivision: {
        code: attrs.ARO_Code || '',
        name: attrs['ARO_ Sub Division'] || attrs.ARO_Sub_Division || ''
      },
      sourceDataset,
      sourceVersion,
      effectiveDate,
      sourceFeatureId: attrs.id || '',
      isSeed: false,
      sourceDiscrepancy: KNOWN_SOURCE_DISCREPANCIES[wardUid] || {
        hasDiscrepancy: false,
        status: 'none'
      }
    });
  }

  return records;
};

const mappingsDiffer = (existing, incoming) => {
  return (
    (existing.division?.code || '') !== (incoming.division?.code || '') ||
    (existing.division?.name || '') !== (incoming.division?.name || '') ||
    (existing.subdivision?.code || '') !== (incoming.subdivision?.code || '') ||
    (existing.subdivision?.name || '') !== (incoming.subdivision?.name || '') ||
    (existing.assemblyConstituency?.no || null) !== (incoming.assemblyConstituency?.no || null) ||
    (existing.population?.total || null) !== (incoming.population?.total || null)
  );
};

/**
 * Computes a dry-run diff between parsed GBA source records and current MongoDB Ward collection.
 */
const planGbaImport = async (records) => {
  const existingWards = await Ward.find({}).lean();
  const existingByUid = new Map(existingWards.map((w) => [w.wardUid || w.wardNumber, w]));
  const incomingUids = new Set(records.map((r) => r.wardUid));

  const newWards = [];
  const renamedWards = [];
  const changedBoundaries = [];
  const changedMappings = [];
  const unchangedWards = [];

  for (const rec of records) {
    const cur = existingByUid.get(rec.wardUid);
    if (!cur) {
      newWards.push(rec.wardUid);
      continue;
    }

    const isRenamed =
      (cur.wardName || '') !== rec.wardName || (cur.wardNameKn || '') !== rec.wardNameKn;
    const isBoundaryChanged = (cur.geometryHash || '') !== rec.geometryHash;
    const isMappingChanged = mappingsDiffer(cur, rec);

    if (isRenamed) renamedWards.push({ wardUid: rec.wardUid, from: cur.wardName, to: rec.wardName });
    if (isBoundaryChanged) changedBoundaries.push(rec.wardUid);
    if (isMappingChanged) changedMappings.push(rec.wardUid);
    if (!isRenamed && !isBoundaryChanged && !isMappingChanged) {
      unchangedWards.push(rec.wardUid);
    }
  }

  const potentiallyRemoved = existingWards
    .filter((w) => !incomingUids.has(w.wardUid || w.wardNumber))
    .map((w) => ({
      wardUid: w.wardUid || null,
      wardNumber: w.wardNumber,
      wardName: w.wardName,
      isSeed: Boolean(w.isSeed)
    }));

  const summary = {
    totalSource: records.length,
    newWards: newWards.length,
    renamedWards: renamedWards.length,
    changedBoundaries: changedBoundaries.length,
    changedMappings: changedMappings.length,
    unchangedWards: unchangedWards.length,
    potentiallyRemoved: potentiallyRemoved.length
  };

  return {
    summary,
    details: {
      newWards,
      renamedWards,
      changedBoundaries,
      changedMappings,
      unchangedWards,
      potentiallyRemoved
    }
  };
};

/**
 * Executes dry-run or idempotent upsert import into MongoDB.
 */
const runGbaImport = async ({
  kmlPath = DEFAULT_KML_PATH,
  apply = false,
  confirm = false,
  executedBy = 'CLI Importer',
  sourceDataset,
  sourceVersion,
  effectiveDate
} = {}) => {
  const records = parseGbaKml(kmlPath, { sourceDataset, sourceVersion, effectiveDate });
  const plan = await planGbaImport(records);
  const importId = `GBA-IMP-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;

  if (!apply) {
    await WardImportLog.create({
      importId,
      sourceDataset: records[0]?.sourceDataset || 'GBA 369 Wards Final Delimitation KML',
      sourceVersion: records[0]?.sourceVersion || '2025-12-01',
      effectiveDate: records[0]?.effectiveDate || new Date('2025-12-01T00:00:00.000Z'),
      mode: 'dry-run',
      summary: plan.summary,
      executedBy
    });

    return { importId, mode: 'dry-run', ...plan };
  }

  const hasAmbiguousOrDestructive =
    plan.summary.changedBoundaries > 0 || plan.summary.potentiallyRemoved > 0;
  if (hasAmbiguousOrDestructive && !confirm) {
    throw new Error(
      'Confirmation required (--confirm) because existing boundaries changed or legacy/unmatched wards exist.'
    );
  }

  // Snapshot existing wards before modifying
  const previousSnapshot = await Ward.find({}).lean();
  const now = new Date();

  const ops = records.map((rec) => {
    const { ...officialFields } = rec;
    return {
      updateOne: {
        filter: { wardUid: rec.wardUid },
        update: {
          $set: {
            ...officialFields,
            importedAt: now
          },
          $setOnInsert: {
            status: 'Active',
            assignedAuthority: '',
            fieldOfficers: []
          }
        },
        upsert: true
      }
    };
  });

  // Ensure partial unique indexes are synced and legacy unique wardNumber_1 is dropped before bulk upsert
  await Ward.syncIndexes();

  if (ops.length > 0) {
    await Ward.bulkWrite(ops, { ordered: false });
  }

  await WardImportLog.create({
    importId,
    sourceDataset: records[0]?.sourceDataset || 'GBA 369 Wards Final Delimitation KML',
    sourceVersion: records[0]?.sourceVersion || '2025-12-01',
    effectiveDate: records[0]?.effectiveDate || new Date('2025-12-01T00:00:00.000Z'),
    mode: 'apply',
    summary: plan.summary,
    previousSnapshot,
    executedBy
  });

  return { importId, mode: 'apply', ...plan };
};

/**
 * Rolls back a specific applied import using its saved pre-import snapshot.
 */
const rollbackGbaImport = async (importId, executedBy = 'CLI Rollback') => {
  const log = await WardImportLog.findOne({ importId, mode: 'apply' });
  if (!log) {
    throw new Error(`Apply import log '${importId}' not found`);
  }
  if (log.rolledBackAt) {
    throw new Error(`Import '${importId}' was already rolled back at ${log.rolledBackAt.toISOString()}`);
  }

  await Ward.deleteMany({});
  if (Array.isArray(log.previousSnapshot) && log.previousSnapshot.length > 0) {
    await Ward.insertMany(log.previousSnapshot, { ordered: false });
  }

  log.rolledBackAt = new Date();
  await log.save();

  const rollbackId = `GBA-RB-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
  await WardImportLog.create({
    importId: rollbackId,
    sourceDataset: log.sourceDataset,
    sourceVersion: log.sourceVersion,
    effectiveDate: log.effectiveDate,
    mode: 'rollback',
    summary: {
      totalSource: log.previousSnapshot.length,
      newWards: 0,
      renamedWards: 0,
      changedBoundaries: 0,
      changedMappings: 0,
      unchangedWards: log.previousSnapshot.length,
      potentiallyRemoved: 0
    },
    executedBy
  });

  return {
    rollbackId,
    rolledBackImportId: importId,
    restoredCount: log.previousSnapshot.length
  };
};

module.exports = {
  DEFAULT_KML_PATH,
  CORPORATION_FULL_NAMES,
  parseGbaKml,
  planGbaImport,
  runGbaImport,
  rollbackGbaImport
};
