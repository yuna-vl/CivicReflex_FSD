/**
 * src/scripts/importDirectorate.js
 *
 * Purpose:
 * CLI tool to inspect (dry-run) or apply the official GBA & Five City Corporations
 * officer contact CSV import.
 *
 * Usage:
 *   node src/scripts/importDirectorate.js --dry-run [--offline]
 *   node src/scripts/importDirectorate.js --apply
 */

const mongoose = require('mongoose');
const connectDB = require('../config/db');
const { runDirectorateImport } = require('../modules/departments/directorateImporter');

const parseCliArgs = (args = process.argv.slice(2)) => {
  const isApply = args.includes('--apply');
  const isOffline = args.includes('--offline');
  return {
    mode: isApply ? 'apply' : 'dry-run',
    isOffline
  };
};

const runCli = async (args = process.argv.slice(2)) => {
  const { mode, isOffline } = parseCliArgs(args);

  if (mode === 'dry-run' && isOffline) {
    return runDirectorateImport({ mode: 'dry-run', skipDbLookup: true });
  }

  // Dry-run must never trigger Mongoose autoIndex or autoCreate on target MongoDB
  const connectOptions =
    mode === 'dry-run' ? { autoIndex: false, autoCreate: false } : {};

  await connectDB(connectOptions);
  try {
    return await runDirectorateImport({
      mode,
      executedBy: 'CLI Importer'
    });
  } finally {
    await mongoose.disconnect();
  }
};

if (require.main === module) {
  runCli()
    .then((result) => {
      console.log(
        JSON.stringify(
          {
            importId: result.importId,
            mode: result.mode,
            asOfDate: result.asOfDate,
            summary: result.summary,
            conflicts: result.conflicts
          },
          null,
          2
        )
      );
    })
    .catch((err) => {
      console.error('[importDirectorate] Failed:', err.message);
      process.exit(1);
    });
}

module.exports = {
  parseCliArgs,
  runCli
};
