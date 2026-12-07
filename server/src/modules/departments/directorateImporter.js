/**
 * src/modules/departments/directorateImporter.js
 *
 * Purpose:
 * Idempotent importer for official Greater Bengaluru Authority (GBA) and
 * Five City Corporations officer contact CSVs (snapshot dated 2025-12-08).
 *
 * Guarantees:
 * - Preserves all 88 source rows (33 GBA head-office + 55 City Corporations).
 * - Preserves names, designations, phones, and emails exactly as published.
 * - Flags irregular emails/phones and shared phone numbers without mutating source values.
 * - Never merges officers by name alone; only shares an officer record when both
 *   normalized name and normalized 10-digit phone match within the same corporation.
 * - Never infers formal Department assignments from designations alone (departmentId stays null).
 * - Protects manuallyVerified records from being overwritten by subsequent imports.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const GovernmentOfficer = require('./governmentOfficer.model');
const OfficerAssignment = require('./officerAssignment.model');
const DirectorateImportLog = require('./directorateImportLog.model');
const { requireAudit } = require('../audit/audit.service');

const DEFAULT_DATA_DIR = path.resolve(__dirname, '../../data/directorate');
const GBA_CSV_FILENAME = 'gba_head_office_officers.csv';
const CORPS_CSV_FILENAME = 'five_city_corporations_officers.csv';

const RECOMMENDED_VERIFICATION_STATUS =
  'Source snapshot: 08 Dec 2025 — current appointment not reverified';

/**
 * RFC-4180 compliant CSV parser for quoted fields and embedded commas.
 */
const parseCsv = (content) => {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  const text = content.replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' && next === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
    } else if (ch === '\n' || ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  if (rows.length === 0) return [];
  const headers = rows[0].map((h) => h.trim());
  return rows
    .slice(1)
    .filter((r) => r.some((cell) => String(cell).trim() !== ''))
    .map((r) => {
      const obj = {};
      headers.forEach((h, idx) => {
        obj[h] = r[idx] !== undefined ? r[idx].trim() : '';
      });
      return obj;
    });
};

const normalizeNameForConflictCheck = (name) => {
  let s = String(name || '').trim();
  s = s.replace(/^(Sri\.?|Smt\.?|Dr\.?|Mr\.?|Ms\.?)\s+/i, '');
  s = s.replace(/\(I\/C\)/gi, '');
  s = s.replace(/,?\s*(I\.?A\.?S\.?|K\.?A\.?S\.?|K\.?M\.?A\.?S\.?)\.?/gi, '');
  s = s.replace(/,?\s*I\/C\.?/gi, '');
  return s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
};

const normalizeDigits = (phone) => String(phone || '').replace(/\D/g, '');

const isValidEmailFormat = (email) => {
  if (!email) return true; // blank is tracked separately
  if (email.toLowerCase().endsWith('.comm')) return false;
  return /^[^\s@]+@[^\s@]+\.[A-Za-z]{2,10}$/.test(email);
};

const shortHash = (input) =>
  crypto.createHash('sha256').update(String(input)).digest('hex').slice(0, 10).toUpperCase();

/**
 * Loads, parses, and analyzes both official CSVs without touching the database.
 */
const prepareDirectorateDataset = (dataDir = DEFAULT_DATA_DIR) => {
  const gbaPath = path.join(dataDir, GBA_CSV_FILENAME);
  const corpsPath = path.join(dataDir, CORPS_CSV_FILENAME);

  if (!fs.existsSync(gbaPath)) {
    throw new Error(`Missing GBA CSV file at ${gbaPath}`);
  }
  if (!fs.existsSync(corpsPath)) {
    throw new Error(`Missing City Corporations CSV file at ${corpsPath}`);
  }

  const gbaRows = parseCsv(fs.readFileSync(gbaPath, 'utf8'));
  const corpsRows = parseCsv(fs.readFileSync(corpsPath, 'utf8'));

  const rawEntries = [];

  gbaRows.forEach((row, idx) => {
    rawEntries.push({
      datasetFile: GBA_CSV_FILENAME,
      rowNumber: idx + 1,
      serialNo: row.source_serial_no ? Number(row.source_serial_no) : idx + 1,
      administrativeLevel: 'GBA Head Office',
      corporationAsPublished: 'Greater Bengaluru Authority',
      zoneAsPublished: 'Head Office',
      nameAsPublished: row.officer_name_as_published,
      designationAsPublished: row.designation_as_published,
      roleAsPublished: row.designation_as_published,
      functionalResponsibility: row.designation_as_published,
      phoneAsPublished: row.phone_as_published,
      emailAsPublished: row.email_as_published,
      source: {
        title: row.source_title,
        url: row.source_url,
        asOfDate: row.source_as_of_date,
        datasetFile: GBA_CSV_FILENAME,
        serialNo: row.source_serial_no ? Number(row.source_serial_no) : idx + 1,
        rowNumber: idx + 1
      }
    });
  });

  corpsRows.forEach((row, idx) => {
    const isCorpWide = String(row.zone_as_published).toLowerCase() === 'corporation-wide';
    const corpName = row.corporation_as_published.startsWith('Bengaluru ')
      ? row.corporation_as_published
      : `Bengaluru ${row.corporation_as_published}`;

    rawEntries.push({
      datasetFile: CORPS_CSV_FILENAME,
      rowNumber: idx + 1,
      serialNo: null,
      administrativeLevel: isCorpWide ? 'City Corporation' : 'Zone',
      corporationAsPublished: corpName,
      zoneAsPublished: row.zone_as_published,
      nameAsPublished: row.officer_name_as_published,
      designationAsPublished: row.role_as_published,
      roleAsPublished: row.role_as_published,
      functionalResponsibility: row.role_as_published,
      phoneAsPublished: row.phone_as_published,
      emailAsPublished: row.email_as_published,
      source: {
        title: row.source_title,
        url: row.source_url,
        asOfDate: row.source_as_of_date,
        datasetFile: CORPS_CSV_FILENAME,
        serialNo: null,
        rowNumber: idx + 1
      }
    });
  });

  // Detect shared phones and name overlaps across entries
  const byPhone = new Map();
  const byNormName = new Map();

  rawEntries.forEach((entry) => {
    const digits = normalizeDigits(entry.phoneAsPublished);
    const normName = normalizeNameForConflictCheck(entry.nameAsPublished);
    entry._digits = digits;
    entry._normName = normName;

    if (digits) {
      if (!byPhone.has(digits)) byPhone.set(digits, []);
      byPhone.get(digits).push(entry);
    }
    if (normName) {
      if (!byNormName.has(normName)) byNormName.set(normName, []);
      byNormName.get(normName).push(entry);
    }
  });

  const conflicts = [];
  const sharedPhoneConflictDigits = new Set();

  byPhone.forEach((entries, digits) => {
    const distinctNames = new Set(entries.map((e) => e._normName));
    if (distinctNames.size > 1) {
      sharedPhoneConflictDigits.add(digits);
      conflicts.push({
        type: 'shared_phone_different_names',
        phoneDigits: digits,
        entries: entries.map((e) => ({
          datasetFile: e.datasetFile,
          rowNumber: e.rowNumber,
          nameAsPublished: e.nameAsPublished,
          corporationAsPublished: e.corporationAsPublished,
          zoneAsPublished: e.zoneAsPublished,
          roleAsPublished: e.roleAsPublished,
          phoneAsPublished: e.phoneAsPublished
        }))
      });
    }
  });

  const nameOverlapKeys = new Set();
  byNormName.forEach((entries, normName) => {
    if (entries.length > 1) {
      const distinctPhones = new Set(entries.map((e) => e._digits));
      const distinctCorps = new Set(entries.map((e) => e.corporationAsPublished));
      if (distinctPhones.size > 1 || distinctCorps.size > 1) {
        nameOverlapKeys.add(normName);
        conflicts.push({
          type: 'name_overlap_across_posts_or_lists',
          normalizedName: normName,
          entries: entries.map((e) => ({
            datasetFile: e.datasetFile,
            rowNumber: e.rowNumber,
            nameAsPublished: e.nameAsPublished,
            corporationAsPublished: e.corporationAsPublished,
            zoneAsPublished: e.zoneAsPublished,
            roleAsPublished: e.roleAsPublished,
            phoneAsPublished: e.phoneAsPublished
          }))
        });
      }
    }
  });

  // Build deduplicated GovernmentOfficer records (ONLY merge when same normName + same 10-digit phone + same corporation)
  const officersMap = new Map();
  const assignments = [];

  rawEntries.forEach((entry) => {
    const flags = [];
    if (!entry.emailAsPublished) {
      flags.push('blank_email');
    } else if (!isValidEmailFormat(entry.emailAsPublished)) {
      flags.push('invalid_email_syntax');
      conflicts.push({
        type: 'irregular_email_syntax',
        datasetFile: entry.datasetFile,
        rowNumber: entry.rowNumber,
        nameAsPublished: entry.nameAsPublished,
        emailAsPublished: entry.emailAsPublished
      });
    }

    if (entry._digits.length !== 10) {
      flags.push('non_10_digit_phone');
      conflicts.push({
        type: 'irregular_phone_length',
        datasetFile: entry.datasetFile,
        rowNumber: entry.rowNumber,
        nameAsPublished: entry.nameAsPublished,
        phoneAsPublished: entry.phoneAsPublished,
        digitsCount: entry._digits.length
      });
    }

    if (sharedPhoneConflictDigits.has(entry._digits)) {
      flags.push('shared_phone_number');
    }

    // Identity key: only coalesce dual postings in the same corporation with identical normalized name + 10-digit phone
    const canCoalesce =
      entry.datasetFile === CORPS_CSV_FILENAME &&
      entry._digits.length === 10 &&
      !sharedPhoneConflictDigits.has(entry._digits);

    const officerIdentityKey = canCoalesce
      ? `CORP|${entry.corporationAsPublished}|${entry._normName}|${entry._digits}`
      : `ROW|${entry.datasetFile}|${entry.rowNumber}`;

    if (!officersMap.has(officerIdentityKey)) {
      const prefix = entry.datasetFile === GBA_CSV_FILENAME ? 'GBA-HO' : 'BCC';
      const officerUid = `${prefix}-${shortHash(officerIdentityKey)}`;

      let conflictGroupKey = null;
      if (sharedPhoneConflictDigits.has(entry._digits)) {
        conflictGroupKey = `PHONE:${entry._digits}`;
      } else if (nameOverlapKeys.has(entry._normName)) {
        conflictGroupKey = `NAME:${entry._normName}`;
      }

      officersMap.set(officerIdentityKey, {
        officerUid,
        nameAsPublished: entry.nameAsPublished,
        designationAsPublished: entry.designationAsPublished,
        phoneAsPublished: entry.phoneAsPublished,
        phoneNormalizedDigits: entry._digits,
        emailAsPublished: entry.emailAsPublished,
        administrativeLevel: entry.administrativeLevel,
        dataQualityFlags: Array.from(new Set(flags)),
        conflictGroupKey,
        source: {
          title: entry.source.title,
          url: entry.source.url,
          asOfDate: entry.source.asOfDate,
          datasetFile: entry.source.datasetFile,
          serialNo: entry.source.serialNo
        },
        verificationStatus: RECOMMENDED_VERIFICATION_STATUS,
        verificationState: sharedPhoneConflictDigits.has(entry._digits)
          ? 'conflict_flagged'
          : 'published_unreverified',
        isActive: true
      });
    } else {
      // Combine designation note if dual posting (e.g. Additional Commissioner + Joint Commissioner)
      const existingOfficer = officersMap.get(officerIdentityKey);
      const roles = existingOfficer.designationAsPublished.split(' / ');
      if (!roles.includes(entry.designationAsPublished)) {
        existingOfficer.designationAsPublished = `${existingOfficer.designationAsPublished} / ${entry.designationAsPublished}`;
      }
      if (existingOfficer.administrativeLevel === 'Zone' && entry.administrativeLevel === 'City Corporation') {
        existingOfficer.administrativeLevel = 'City Corporation';
      }
      flags.forEach((f) => {
        if (!existingOfficer.dataQualityFlags.includes(f)) {
          existingOfficer.dataQualityFlags.push(f);
        }
      });
    }

    const officerRecord = officersMap.get(officerIdentityKey);
    const assignmentKey = `ASN-${shortHash(
      `${entry.datasetFile}|${entry.rowNumber}|${entry.corporationAsPublished}|${entry.zoneAsPublished}`
    )}`;

    assignments.push({
      assignmentKey,
      officerUid: officerRecord.officerUid,
      departmentId: null, // Strictly null: never inferred from designation alone
      administrativeLevel: entry.administrativeLevel,
      corporationAsPublished: entry.corporationAsPublished,
      zoneAsPublished: entry.zoneAsPublished,
      roleAsPublished: entry.roleAsPublished,
      functionalResponsibility: entry.functionalResponsibility,
      effectiveDate: null,
      source: {
        title: entry.source.title,
        url: entry.source.url,
        asOfDate: entry.source.asOfDate,
        datasetFile: entry.source.datasetFile,
        rowNumber: entry.source.rowNumber
      },
      verificationStatus: RECOMMENDED_VERIFICATION_STATUS,
      isActive: true
    });
  });

  return {
    gbaRowsCount: gbaRows.length,
    corpsRowsCount: corpsRows.length,
    totalSourceRows: rawEntries.length,
    officers: Array.from(officersMap.values()),
    assignments,
    conflicts
  };
};

/**
 * Runs the directorate import in 'dry-run' or 'apply' mode.
 * When `skipDbLookup` is true in dry-run, computes counts purely from the CSVs.
 */
const runDirectorateImport = async ({
  mode = 'dry-run',
  dataDir = DEFAULT_DATA_DIR,
  executedBy = 'CLI Importer',
  actor = null,
  skipDbLookup = false
} = {}) => {
  if (!['dry-run', 'apply'].includes(mode)) {
    throw new Error(`Invalid import mode '${mode}'. Expected 'dry-run' or 'apply'.`);
  }

  const prepared = prepareDirectorateDataset(dataDir);
  const importId = `DIR-IMP-${new Date().toISOString().replace(/[:.]/g, '-')}`;

  const summary = {
    totalSourceRows: prepared.totalSourceRows,
    gbaRows: prepared.gbaRowsCount,
    corporationRows: prepared.corpsRowsCount,
    officersCreated: 0,
    officersUpdated: 0,
    officersUnchanged: 0,
    assignmentsCreated: 0,
    assignmentsUpdated: 0,
    assignmentsUnchanged: 0,
    conflictsCount: prepared.conflicts.length,
    dataQualityFlagsCount: prepared.officers.reduce(
      (acc, o) => acc + (o.dataQualityFlags.length > 0 ? 1 : 0),
      0
    )
  };

  if (mode === 'dry-run' && skipDbLookup) {
    summary.officersCreated = prepared.officers.length;
    summary.assignmentsCreated = prepared.assignments.length;
    return {
      importId,
      mode,
      asOfDate: '2025-12-08',
      summary,
      officers: prepared.officers,
      assignments: prepared.assignments,
      conflicts: prepared.conflicts
    };
  }

  const existingOfficers = await GovernmentOfficer.find({
    officerUid: { $in: prepared.officers.map((o) => o.officerUid) }
  }).lean();
  const officerByUid = new Map(existingOfficers.map((o) => [o.officerUid, o]));

  const existingAssignments = await OfficerAssignment.find({
    assignmentKey: { $in: prepared.assignments.map((a) => a.assignmentKey) }
  }).lean();
  const assignmentByKey = new Map(existingAssignments.map((a) => [a.assignmentKey, a]));

  const officerObjectIdMap = new Map();
  existingOfficers.forEach((o) => officerObjectIdMap.set(o.officerUid, o._id));

  for (const officerData of prepared.officers) {
    const existing = officerByUid.get(officerData.officerUid);
    if (!existing) {
      summary.officersCreated += 1;
      if (mode === 'apply') {
        const created = await GovernmentOfficer.create(officerData);
        officerObjectIdMap.set(officerData.officerUid, created._id);
      }
    } else if (existing.manuallyVerified) {
      // Do not overwrite manually verified administrative corrections
      summary.officersUnchanged += 1;
    } else {
      const changed =
        existing.nameAsPublished !== officerData.nameAsPublished ||
        existing.designationAsPublished !== officerData.designationAsPublished ||
        existing.phoneAsPublished !== officerData.phoneAsPublished ||
        existing.emailAsPublished !== officerData.emailAsPublished ||
        existing.administrativeLevel !== officerData.administrativeLevel;

      if (changed) {
        summary.officersUpdated += 1;
        if (mode === 'apply') {
          await GovernmentOfficer.updateOne(
            { _id: existing._id },
            { $set: officerData }
          );
        }
      } else {
        summary.officersUnchanged += 1;
      }
    }
  }

  for (const asnData of prepared.assignments) {
    const existing = assignmentByKey.get(asnData.assignmentKey);
    const officerObjectId = officerObjectIdMap.get(asnData.officerUid) || null;

    if (!existing) {
      summary.assignmentsCreated += 1;
      if (mode === 'apply') {
        await OfficerAssignment.create({
          assignmentKey: asnData.assignmentKey,
          officerId: officerObjectId,
          departmentId: null,
          administrativeLevel: asnData.administrativeLevel,
          corporationAsPublished: asnData.corporationAsPublished,
          zoneAsPublished: asnData.zoneAsPublished,
          roleAsPublished: asnData.roleAsPublished,
          functionalResponsibility: asnData.functionalResponsibility,
          effectiveDate: asnData.effectiveDate,
          source: asnData.source,
          verificationStatus: asnData.verificationStatus,
          isActive: true
        });
      }
    } else if (existing.manuallyVerified) {
      summary.assignmentsUnchanged += 1;
    } else {
      const changed =
        existing.corporationAsPublished !== asnData.corporationAsPublished ||
        existing.zoneAsPublished !== asnData.zoneAsPublished ||
        existing.roleAsPublished !== asnData.roleAsPublished;

      if (changed) {
        summary.assignmentsUpdated += 1;
        if (mode === 'apply') {
          await OfficerAssignment.updateOne(
            { _id: existing._id },
            {
              $set: {
                officerId: officerObjectId,
                administrativeLevel: asnData.administrativeLevel,
                corporationAsPublished: asnData.corporationAsPublished,
                zoneAsPublished: asnData.zoneAsPublished,
                roleAsPublished: asnData.roleAsPublished,
                functionalResponsibility: asnData.functionalResponsibility,
                source: asnData.source
              }
            }
          );
        }
      } else {
        summary.assignmentsUnchanged += 1;
      }
    }
  }

  if (mode === 'apply') {
    await DirectorateImportLog.create({
      importId,
      mode,
      asOfDate: '2025-12-08',
      sourceFiles: [GBA_CSV_FILENAME, CORPS_CSV_FILENAME],
      summary,
      conflicts: prepared.conflicts,
      executedBy
    });

    await requireAudit({
      action: 'DIRECTORATE_IMPORT_APPLIED',
      relatedRecord: importId,
      user: actor ? `${actor.name} (${actor.userCode})` : `${executedBy} (SYS-IMPORT)`,
      role: actor ? actor.role : 'admin',
      description: `Applied official GBA/City Corporations directorate import (${summary.totalSourceRows} rows: ${summary.officersCreated} officers created, ${summary.assignmentsCreated} assignments created, ${summary.conflictsCount} conflicts flagged)`
    });
  }

  return {
    importId,
    mode,
    asOfDate: '2025-12-08',
    summary,
    conflicts: prepared.conflicts
  };
};

module.exports = {
  DEFAULT_DATA_DIR,
  GBA_CSV_FILENAME,
  CORPS_CSV_FILENAME,
  RECOMMENDED_VERIFICATION_STATUS,
  parseCsv,
  prepareDirectorateDataset,
  runDirectorateImport
};
