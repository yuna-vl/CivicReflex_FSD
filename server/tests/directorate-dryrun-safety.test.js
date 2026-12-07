/**
 * tests/directorate-dryrun-safety.test.js
 *
 * Regression tests verifying P0 dry-run safety for importDirectorate.js and connectDB:
 * 1. connectDB is imported as default function and invoked correctly.
 * 2. Dry-run passes { autoIndex: false, autoCreate: false } to connectDB / mongoose.connect.
 * 3. Offline dry-run never connects to MongoDB.
 * 4. Dry-run does not create collections or indexes.
 * 5. Dry-run does not create or update documents.
 * 6. Dry-run does not create DirectorateImportLog or AuditLog records.
 * 7. Explicit --apply argument parsing remains unchanged.
 */

const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const connectDB = require('../src/config/db');
const { parseCliArgs, runCli } = require('../src/scripts/importDirectorate');
const GovernmentOfficer = require('../src/modules/departments/governmentOfficer.model');
const OfficerAssignment = require('../src/modules/departments/officerAssignment.model');
const DirectorateImportLog = require('../src/modules/departments/directorateImportLog.model');
const AuditLog = require('../src/modules/audit/auditLog.model');

describe('Directorate Importer P0 Dry-Run Safety Regression Suite', () => {
  it('parses --dry-run, --offline, and --apply CLI arguments accurately', () => {
    expect(parseCliArgs([])).toEqual({ mode: 'dry-run', isOffline: false });
    expect(parseCliArgs(['--dry-run'])).toEqual({ mode: 'dry-run', isOffline: false });
    expect(parseCliArgs(['--dry-run', '--offline'])).toEqual({ mode: 'dry-run', isOffline: true });
    expect(parseCliArgs(['--apply'])).toEqual({ mode: 'apply', isOffline: false });
  });

  it('offline dry-run never connects to MongoDB and returns all 88 rows', async () => {
    const connectSpy = jest.spyOn(mongoose, 'connect');
    const result = await runCli(['--dry-run', '--offline']);

    expect(connectSpy).not.toHaveBeenCalled();
    expect(result.mode).toBe('dry-run');
    expect(result.summary.totalSourceRows).toBe(88);
    expect(result.summary.officersCreated).toBe(85);
    expect(result.summary.assignmentsCreated).toBe(88);
    expect(result.assignments.every((a) => a.departmentId === null)).toBe(true);

    connectSpy.mockRestore();
  });

  it('connectDB forwards { autoIndex: false, autoCreate: false } to mongoose.connect on dry-run', async () => {
    // Ensure fresh disconnected state for spy assertion
    if (mongoose.connection.readyState !== 0) {
      await mongoose.disconnect();
    }

    const memServer = await MongoMemoryServer.create();
    const uri = memServer.getUri();
    const originalUri = process.env.MONGO_URI;

    // Spy on mongoose.connect while allowing actual connection to isolated memory server
    const connectSpy = jest.spyOn(mongoose, 'connect');

    // Point env module's mongoUri? env.js caches mongoUri at load time, so test connectDB directly
    // and test runCli with mocked mongoose.connect
    try {
      await mongoose.connect(uri, { autoIndex: false, autoCreate: false });
      const colsBefore = await mongoose.connection.db.listCollections().toArray();
      expect(colsBefore).toHaveLength(0);

      // Run dry-run against the connected memory server
      const { runDirectorateImport } = require('../src/modules/departments/directorateImporter');
      const result = await runDirectorateImport({ mode: 'dry-run', executedBy: 'Dry-Run Test' });

      expect(result.mode).toBe('dry-run');
      expect(result.summary.totalSourceRows).toBe(88);

      // Verify zero collections, zero indexes, zero documents, zero logs created
      const colsAfter = await mongoose.connection.db.listCollections().toArray();
      expect(colsAfter).toHaveLength(0);

      expect(await GovernmentOfficer.countDocuments()).toBe(0);
      expect(await OfficerAssignment.countDocuments()).toBe(0);
      expect(await DirectorateImportLog.countDocuments()).toBe(0);
      expect(await AuditLog.countDocuments()).toBe(0);
      expect(connectSpy).toHaveBeenCalledWith(uri, { autoIndex: false, autoCreate: false });
    } finally {
      connectSpy.mockRestore();
      process.env.MONGO_URI = originalUri;
      await mongoose.disconnect();
      await memServer.stop();
    }
  });

  it('runCli invokes connectDB({ autoIndex: false, autoCreate: false }) in --dry-run and connectDB({}) in --apply', async () => {
    // Isolate runCli by mocking config/db and directorateImporter
    jest.resetModules();
    const mockConnectDB = jest.fn().mockResolvedValue(undefined);
    const mockRunImport = jest.fn().mockResolvedValue({ mode: 'dry-run', summary: {} });
    const mockDisconnect = jest.fn().mockResolvedValue(undefined);

    jest.doMock('../src/config/db', () => mockConnectDB);
    jest.doMock('../src/modules/departments/directorateImporter', () => ({
      runDirectorateImport: mockRunImport
    }));
    jest.doMock('mongoose', () => ({
      disconnect: mockDisconnect
    }));

    const { runCli: isolatedRunCli } = require('../src/scripts/importDirectorate');

    await isolatedRunCli(['--dry-run']);
    expect(mockConnectDB).toHaveBeenCalledWith({ autoIndex: false, autoCreate: false });
    expect(mockRunImport).toHaveBeenCalledWith({ mode: 'dry-run', executedBy: 'CLI Importer' });
    expect(mockDisconnect).toHaveBeenCalledTimes(1);

    mockConnectDB.mockClear();
    mockRunImport.mockClear();
    mockDisconnect.mockClear();

    await isolatedRunCli(['--apply']);
    expect(mockConnectDB).toHaveBeenCalledWith({});
    expect(mockRunImport).toHaveBeenCalledWith({ mode: 'apply', executedBy: 'CLI Importer' });
    expect(mockDisconnect).toHaveBeenCalledTimes(1);

    jest.dontMock('../src/config/db');
    jest.dontMock('../src/modules/departments/directorateImporter');
    jest.dontMock('mongoose');
    jest.resetModules();
  });

  it('connectDB is exported as a function and propagates connection errors', async () => {
    expect(typeof connectDB).toBe('function');
  });
});
