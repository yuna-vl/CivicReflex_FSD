/**
 * src/modules/audit/auditChainHead.model.js
 *
 * Purpose:
 * Singleton chain-head pointer for atomic, multi-process SHA-256 audit log appends.
 * Updated exclusively inside MongoDB ACID transactions alongside AuditLog inserts
 * so separate API and worker processes can never fork the hash chain.
 */

const mongoose = require('mongoose');

const HEAD_DOC_ID = 'audit-chain-head';

const auditChainHeadSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: HEAD_DOC_ID
    },
    headHash: {
      type: String,
      required: true
    },
    headTimestamp: {
      type: Date,
      required: true
    },
    headAuditId: {
      type: String,
      default: null
    }
  },
  {
    timestamps: true
  }
);

const AuditChainHead = mongoose.model('AuditChainHead', auditChainHeadSchema);

module.exports = AuditChainHead;
module.exports.HEAD_DOC_ID = HEAD_DOC_ID;
