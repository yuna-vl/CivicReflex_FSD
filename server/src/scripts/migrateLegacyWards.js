/**
 * src/scripts/migrateLegacyWards.js
 *
 * CLI runner for migrating pre-GBA reports and tickets.
 * Usage:
 *   Dry-run (default): npm run migrate:legacy-wards
 *   Apply migration:   npm run migrate:legacy-wards -- --apply
 */

const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const mongoose = require('mongoose');
const connectDB = require('../config/db');
const { migrateLegacyRecords } = require('../modules/wards/legacyMigration.service');

const main = async () => {
  const apply = process.argv.includes('--apply');
  await connectDB();
  try {
    const summary = await migrateLegacyRecords({ apply, executedBy: 'CLI Migration' });
    console.log('[GBA Legacy Migration]', JSON.stringify(summary, null, 2));
  } finally {
    await mongoose.disconnect();
  }
};

main().catch((err) => {
  console.error('[GBA Legacy Migration Error]', err.message);
  process.exit(1);
});
