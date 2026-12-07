/**
 * src/modules/audit/audit.service.js
 * 
 * Purpose:
 * Service layer for logging audit entries through a single serialized queue.
 * Calculates cryptographic SHA-256 hash chains (prevHash + content -> hash),
 * provides verification to identify broken records, and generates CSV exports.
 */

const crypto = require('crypto');
const mongoose = require('mongoose');
const AuditLog = require('./auditLog.model');
const AuditChainHead = require('./auditChainHead.model');
const { HEAD_DOC_ID } = require('./auditChainHead.model');
const { Counter, nextSequence } = require('../../utils/counter');
const NotificationOutbox = require('../notifications/notificationOutbox.model');

const GENESIS_HASH = '0'.repeat(64);

/**
 * Computes SHA-256 hash for an audit record given its previous hash
 */
const computeHash = (prevHash, auditId, timestamp, action, relatedRecord, user, role, description) => {
  const timeStr = timestamp instanceof Date ? timestamp.toISOString() : new Date(timestamp).toISOString();
  const payload = [
    prevHash,
    auditId,
    timeStr,
    action || '',
    relatedRecord || '',
    user || '',
    role || '',
    description || ''
  ].join('|');

  return crypto.createHash('sha256').update(payload).digest('hex');
};

/**
 * Ensures collections & indexes exist before running multi-document transactions.
 */
let initPromise = null;
const ensureAuditCollectionsReady = () => {
  if (!initPromise) {
    const modelInits = [
      AuditLog.init(),
      AuditChainHead.init(),
      Counter.init(),
      NotificationOutbox.init()
    ];
    for (const modelName of ['Report', 'Ticket', 'Notification', 'MergeRecord']) {
      if (mongoose.models[modelName]) {
        modelInits.push(mongoose.models[modelName].init());
      }
    }
    initPromise = Promise.all(modelInits).catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
};

/**
 * Appends an audit entry within an already-open Mongoose ClientSession transaction.
 * Preserves AuditChainHead conditional locking, monotonic timestamps, and SHA-256 computeHash().
 */
const appendAuditInSession = async (session, { action, relatedRecord, user, role, description }) => {
  // 1. Read or concurrency-safely bootstrap the singleton AuditChainHead
  let head = await AuditChainHead.findOne({ _id: HEAD_DOC_ID }).session(session);
  if (!head) {
    const latest = await AuditLog.findOne()
      .sort({ timestamp: -1, createdAt: -1, _id: -1 })
      .session(session);

    const bootstrapHash = latest ? latest.hash : GENESIS_HASH;
    const bootstrapTs = latest ? latest.timestamp : new Date(0);
    const bootstrapAuditId = latest ? latest.auditId : null;

    try {
      head = await AuditChainHead.findOneAndUpdate(
        { _id: HEAD_DOC_ID },
        {
          $setOnInsert: {
            _id: HEAD_DOC_ID,
            headHash: bootstrapHash,
            headTimestamp: bootstrapTs,
            headAuditId: bootstrapAuditId
          }
        },
        { upsert: true, new: true, session }
      );
    } catch (bootstrapErr) {
      if (bootstrapErr && bootstrapErr.code === 11000) {
        bootstrapErr.errorLabels = ['TransientTransactionError'];
      }
      throw bootstrapErr;
    }
  }

  const prevHash = head.headHash;

  // 2. Enforce strictly monotonic timestamp aligned with verifyChain() sort order
  const minNextMs = head.headTimestamp ? new Date(head.headTimestamp).getTime() + 1 : 0;
  const entryTimestamp = new Date(Math.max(Date.now(), minNextMs));

  // 3. Allocate sequence inside the transaction (rolls back on abort)
  const year = entryTimestamp.getUTCFullYear();
  const seq = await nextSequence('audit', 1001, { session });
  const auditId = `AUD-${year}-${seq}`;

  const hash = computeHash(
    prevHash,
    auditId,
    entryTimestamp,
    action,
    relatedRecord,
    user,
    role,
    description
  );

  const newLog = new AuditLog({
    auditId,
    timestamp: entryTimestamp,
    action,
    relatedRecord: relatedRecord || '',
    user: user || 'System (SYS-0000)',
    role: role || 'system',
    description: description || '',
    prevHash,
    hash
  });

  const savedLog = await newLog.save({ session });

  // 4. Conditional chain-head update verifying expected prevHash
  const headUpdate = await AuditChainHead.updateOne(
    { _id: HEAD_DOC_ID, headHash: prevHash },
    {
      $set: {
        headHash: hash,
        headTimestamp: entryTimestamp,
        headAuditId: auditId
      }
    },
    { session }
  );

  if (headUpdate.matchedCount !== 1) {
    const conflictErr = new Error('AuditChainHead conditional update failed (prevHash mismatch)');
    conflictErr.code = 112;
    conflictErr.errorLabels = ['TransientTransactionError'];
    throw conflictErr;
  }

  return savedLog;
};

/**
 * Runs a caller-provided callback inside a MongoDB ACID transaction alongside
 * audit-chain readiness so business mutations and audit writes commit atomically.
 */
const runInAuditTransaction = async (fn) => {
  await ensureAuditCollectionsReady();
  const session = await mongoose.startSession();
  let result;
  try {
    await session.withTransaction(
      async () => {
        result = await fn(session);
      },
      {
        readConcern: { level: 'snapshot' },
        writeConcern: { w: 'majority' }
      }
    );
  } finally {
    await session.endSession();
  }
  return result;
};

/**
 * Atomically appends an audit entry using a MongoDB ACID transaction and
 * conditional AuditChainHead update. Safe across multiple processes (API + worker).
 * Fails closed if transactions are unavailable.
 */
const _writeAuditEntry = async (params) => {
  return runInAuditTransaction((session) => appendAuditInSession(session, params));
};

/**
 * Strict audit logger for security-sensitive and governance operations.
 * Propagates transactional failures so callers never return an unaudited 2xx.
 */
const requireAudit = (params) => _writeAuditEntry(params);

/**
 * Safe external audit logger for non-blocking telemetry (e.g. failed login attempts).
 * Logs failure without crashing the caller, never falling back to an in-process queue.
 */
const logAudit = (params) => {
  return _writeAuditEntry(params).catch((err) => {
    console.error('[AuditLog Failure] Transactional audit write failed:', err.message);
    return null;
  });
};

/**
 * Retrieves paginated audit logs with search and filtering
 */
const getAuditLogs = async (queryParams) => {
  const { role, action, q, page: rawPage, limit: rawLimit } = queryParams;

  const page = parseInt(rawPage, 10) > 0 ? parseInt(rawPage, 10) : 1;
  const limit = parseInt(rawLimit, 10) > 0 ? Math.min(parseInt(rawLimit, 10), 100) : 20;
  const skip = (page - 1) * limit;

  const filter = {};
  if (typeof role === 'string' && role.trim()) filter.role = role.trim();
  if (typeof action === 'string' && action.trim()) filter.action = action.trim();
  if (typeof q === 'string' && q.trim()) {
    const regex = new RegExp(q.trim().replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&'), 'i');
    filter.$or = [{ relatedRecord: regex }, { user: regex }, { description: regex }];
  }

  const [items, total] = await Promise.all([
    AuditLog.find(filter).sort({ timestamp: -1, _id: -1 }).skip(skip).limit(limit),
    AuditLog.countDocuments(filter)
  ]);

  return { items, page, limit, total };
};

/**
 * Exports audit logs as a CSV formatted string (Part 5)
 */
const exportAuditLogsCsv = async (queryParams) => {
  const { role, action, q } = queryParams;
  const filter = {};
  if (typeof role === 'string' && role.trim()) filter.role = role.trim();
  if (typeof action === 'string' && action.trim()) filter.action = action.trim();
  if (typeof q === 'string' && q.trim()) {
    const regex = new RegExp(q.trim().replace(/[-[\]{}()*+?.,\\^$|#\s]/g, '\\$&'), 'i');
    filter.$or = [{ relatedRecord: regex }, { user: regex }, { description: regex }];
  }

  const logs = await AuditLog.find(filter).sort({ timestamp: -1, _id: -1 });

  const headers = ['auditId', 'timestamp', 'action', 'relatedRecord', 'user', 'role', 'description', 'prevHash', 'hash'];
  const escapeCsv = (str) => `"${String(str ?? '').replace(/"/g, '""')}"`;

  const rows = logs.map((log) => [
    escapeCsv(log.auditId),
    escapeCsv(log.timestamp instanceof Date ? log.timestamp.toISOString() : log.timestamp),
    escapeCsv(log.action),
    escapeCsv(log.relatedRecord),
    escapeCsv(log.user),
    escapeCsv(log.role),
    escapeCsv(log.description),
    escapeCsv(log.prevHash),
    escapeCsv(log.hash)
  ].join(','));

  return [headers.join(','), ...rows].join('\n');
};

/**
 * Re-computes the entire cryptographic chain to verify integrity
 */
const verifyChain = async () => {
  const logs = await AuditLog.find().sort({ timestamp: 1, createdAt: 1, _id: 1 });

  let expectedPrevHash = GENESIS_HASH;

  for (let i = 0; i < logs.length; i++) {
    const entry = logs[i];

    // Check link with previous block
    if (entry.prevHash !== expectedPrevHash) {
      return {
        status: 'broken',
        brokenAuditId: entry.auditId,
        index: i,
        reason: `Previous hash mismatch: expected '${expectedPrevHash}', found '${entry.prevHash}'`
      };
    }

    // Recompute current hash
    const expectedHash = computeHash(
      entry.prevHash,
      entry.auditId,
      entry.timestamp,
      entry.action,
      entry.relatedRecord,
      entry.user,
      entry.role,
      entry.description
    );

    if (entry.hash !== expectedHash) {
      return {
        status: 'broken',
        brokenAuditId: entry.auditId,
        index: i,
        reason: `Hash mismatch: expected '${expectedHash}', found '${entry.hash}'`
      };
    }

    expectedPrevHash = entry.hash;
  }

  return {
    status: 'intact',
    count: logs.length
  };
};

module.exports = {
  logAudit,
  requireAudit,
  appendAuditInSession,
  runInAuditTransaction,
  _writeAuditEntry,
  getAuditLogs,
  exportAuditLogsCsv,
  verifyChain
};
