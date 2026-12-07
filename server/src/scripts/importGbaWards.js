/**
 * src/scripts/importGbaWards.js
 *
 * CLI runner for safe, idempotent GBA 369-ward import, dry-run, and rollback.
 *
 * Usage:
 *   Dry-run (default): npm run import:gba-wards
 *   Apply import:      npm run import:gba-wards -- --apply --confirm
 *   Rollback import:   npm run import:gba-wards -- --rollback <importId>
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const mongoose = require('mongoose');
const connectDB = require('../config/db');
const {
  DEFAULT_KML_PATH,
  runGbaImport,
  rollbackGbaImport
} = require('../modules/wards/gbaImporter');

const parseCliArgs = () => {
  const args = process.argv.slice(2);
  const opts = {
    apply: false,
    confirm: false,
    rollback: null,
    file: DEFAULT_KML_PATH
  };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--apply') opts.apply = true;
    else if (args[i] === '--confirm') opts.confirm = true;
    else if (args[i] === '--rollback' && args[i + 1]) opts.rollback = args[++i];
    else if (args[i] === '--file' && args[i + 1]) opts.file = path.resolve(args[++i]);
  }
  return opts;
};

const main = async () => {
  const opts = parseCliArgs();
  await connectDB();

  try {
    if (opts.rollback) {
      const res = await rollbackGbaImport(opts.rollback, 'CLI Rollback');
      console.log('[GBA Import] Rollback complete:', JSON.stringify(res, null, 2));
    } else {
      const res = await runGbaImport({
        kmlPath: opts.file,
        apply: opts.apply,
        confirm: opts.confirm,
        executedBy: 'CLI Importer'
      });
      console.log(`[GBA Import] Mode: ${res.mode} | ImportId: ${res.importId}`);
      console.log('[GBA Import] Summary:', JSON.stringify(res.summary, null, 2));
      if (res.details.potentiallyRemoved.length > 0) {
        console.log(
          '[GBA Import] Unmatched/Legacy wards preserved (not deleted):',
          JSON.stringify(res.details.potentiallyRemoved, null, 2)
        );
      }
    }
  } finally {
    await mongoose.disconnect();
  }
};

main().catch((err) => {
  console.error('[GBA Import Error]', err.message);
  process.exit(1);
});
