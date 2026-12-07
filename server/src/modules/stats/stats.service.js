/**
 * src/modules/stats/stats.service.js
 */

const fs = require('fs');
const path = require('path');
const PortalStats = require('./portalStats.model');
const Ward = require('../wards/ward.model');
const {
  DEFAULT_DATA_DIR,
  CORPS_CSV_FILENAME,
  RECOMMENDED_VERIFICATION_STATUS,
  parseCsv
} = require('../departments/directorateImporter');

const GLOBAL_STATS_ID = 'global';
const DIRECTORY_ROLES = new Set(['Chief Engineer', 'Commissioner']);

const getVisitorCount = async () => {
  const doc = await PortalStats.findById(GLOBAL_STATS_ID).lean();
  return Number(doc?.totalVisitors || 0);
};

const recordPortalVisit = async () => {
  const doc = await PortalStats.findOneAndUpdate(
    { _id: GLOBAL_STATS_ID },
    { $inc: { totalVisitors: 1 } },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  ).lean();

  return Number(doc?.totalVisitors || 0);
};

const normalizeCorpKey = (name) =>
  String(name || '')
    .toLowerCase()
    .replace(/\bbengaluru\b/g, '')
    .replace(/\s+/g, ' ')
    .trim();

const getPublicWardOfficersDirectory = async () => {
  const csvPath = path.join(DEFAULT_DATA_DIR, CORPS_CSV_FILENAME);
  const content = await fs.promises.readFile(csvPath, 'utf8');
  const rows = parseCsv(content);

  let wardCountsByCorp = new Map();
  try {
    const corpAgg = await Ward.aggregate([
      { $match: { isSeed: { $ne: true } } },
      {
        $group: {
          _id: '$corporationName',
          corporationCode: { $first: '$corporationCode' },
          wardCount: { $sum: 1 }
        }
      }
    ]);
    wardCountsByCorp = new Map(
      corpAgg.map((item) => [
        normalizeCorpKey(item._id),
        { wardCount: item.wardCount, corporationCode: item.corporationCode || '' }
      ])
    );
  } catch {
    // Ward collection may be empty/unavailable in some environments; directory CSV still works
  }

  const officers = rows
    .filter((row) => DIRECTORY_ROLES.has(row.role_as_published))
    .map((row) => {
      const corpMeta = wardCountsByCorp.get(normalizeCorpKey(row.corporation_as_published));
      return {
        corporation: row.corporation_as_published,
        corporationCode: corpMeta?.corporationCode || '',
        wardCount: corpMeta?.wardCount ?? null,
        zone: row.zone_as_published,
        officerName: row.officer_name_as_published,
        designation: row.role_as_published,
        phone: row.phone_as_published || '',
        email: row.email_as_published || '',
        sourceAsOfDate: row.source_as_of_date || '2025-12-08'
      };
    });

  return {
    sourceAsOfDate: '2025-12-08',
    verificationNote: RECOMMENDED_VERIFICATION_STATUS,
    officers
  };
};

module.exports = {
  getVisitorCount,
  recordPortalVisit,
  getPublicWardOfficersDirectory
};
