/**
 * src/scripts/backfillDepartmentVerification.js
 *
 * Purpose:
 * Safe, non-destructive backfill script for the 5 legacy demo Department records:
 *   ACC-CELL, DRN-WATER, ELEC-INFRA, PWD-ROADS, SWM-HEALTH
 * Sets ONLY `verificationStatus: 'demo_unverified'` without modifying _id, code,
 * name, isSeed, isActive, nodalOfficerId, or any linked references.
 *
 * Usage:
 *   Dry-run (default): node src/scripts/backfillDepartmentVerification.js --dry-run
 *   Apply:             node src/scripts/backfillDepartmentVerification.js --apply
 */

const mongoose = require('mongoose');
const connectDB = require('../config/db');
const Department = require('../modules/departments/department.model');

const TARGET_CODES = [
  'ACC-CELL',
  'DRN-WATER',
  'ELEC-INFRA',
  'PWD-ROADS',
  'SWM-HEALTH'
];

const parseCliArgs = (args = process.argv.slice(2)) => ({
  mode: args.includes('--apply') ? 'apply' : 'dry-run'
});

/**
 * Inspects and (when mode === 'apply') updates ONLY verificationStatus to 'demo_unverified'
 * on the 5 exact target Department codes. Refuses to proceed if any target is missing,
 * duplicated, or already marked 'verified'.
 */
const runDepartmentBackfill = async ({ mode = 'dry-run' } = {}) => {
  if (!['dry-run', 'apply'].includes(mode)) {
    throw new Error(`Invalid mode '${mode}'. Expected 'dry-run' or 'apply'.`);
  }

  const docs = await Department.find({ code: { $in: TARGET_CODES } })
    .select('_id code name isSeed isActive verificationStatus')
    .sort({ code: 1 })
    .lean();

  // Verify exact 1-to-1 presence of all 5 target codes
  const byCode = new Map();
  for (const doc of docs) {
    if (!byCode.has(doc.code)) byCode.set(doc.code, []);
    byCode.get(doc.code).push(doc);
  }

  const missing = TARGET_CODES.filter((c) => !byCode.has(c));
  const duplicated = TARGET_CODES.filter((c) => (byCode.get(c)?.length || 0) > 1);

  if (missing.length > 0) {
    throw new Error(`Aborting backfill: missing target department codes: ${missing.join(', ')}`);
  }
  if (duplicated.length > 0) {
    throw new Error(`Aborting backfill: duplicate target department codes: ${duplicated.join(', ')}`);
  }

  const alreadyVerified = docs.filter((d) => d.verificationStatus === 'verified');
  if (alreadyVerified.length > 0) {
    throw new Error(
      `Aborting backfill: target department(s) already verified (${alreadyVerified.map((d) => d.code).join(', ')}). Manual review required instead of downgrading.`
    );
  }

  const results = [];
  let updatedCount = 0;
  let unchangedCount = 0;

  for (const doc of docs) {
    const beforeStatus = doc.verificationStatus ?? null;
    const needsUpdate = beforeStatus !== 'demo_unverified';

    if (needsUpdate && mode === 'apply') {
      await Department.updateOne(
        { _id: doc._id, verificationStatus: { $ne: 'verified' } },
        { $set: { verificationStatus: 'demo_unverified' } }
      );
      updatedCount += 1;
    } else if (needsUpdate) {
      updatedCount += 1;
    } else {
      unchangedCount += 1;
    }

    results.push({
      _id: String(doc._id),
      code: doc.code,
      name: doc.name,
      beforeVerificationStatus: beforeStatus,
      afterVerificationStatus: 'demo_unverified',
      action: needsUpdate ? (mode === 'apply' ? 'updated' : 'would_update') : 'unchanged'
    });
  }

  return {
    mode,
    targetedCount: docs.length,
    updatedCount,
    unchangedCount,
    records: results
  };
};

const runCli = async (args = process.argv.slice(2)) => {
  const { mode } = parseCliArgs(args);
  const connectOptions =
    mode === 'dry-run' ? { autoIndex: false, autoCreate: false } : {};

  await connectDB(connectOptions);
  try {
    return await runDepartmentBackfill({ mode });
  } finally {
    await mongoose.disconnect();
  }
};

if (require.main === module) {
  runCli()
    .then((res) => {
      console.log(JSON.stringify(res, null, 2));
    })
    .catch((err) => {
      console.error('[backfillDepartmentVerification] Aborted:', err.message);
      process.exit(1);
    });
}

module.exports = {
  TARGET_CODES,
  parseCliArgs,
  runDepartmentBackfill,
  runCli
};
