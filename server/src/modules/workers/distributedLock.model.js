/**
 * src/modules/workers/distributedLock.model.js
 *
 * MongoDB-backed distributed lease with automatic expiry for multi-instance
 * worker coordination (e.g. preventing concurrent SLA sweeps across instances).
 */

const mongoose = require('mongoose');

const distributedLockSchema = new mongoose.Schema(
  {
    lockKey: {
      type: String,
      required: true,
      unique: true,
      trim: true
    },
    holderId: {
      type: String,
      required: true,
      trim: true
    },
    acquiredAt: {
      type: Date,
      required: true,
      default: Date.now
    },
    expiresAt: {
      type: Date,
      required: true
    }
  },
  {
    timestamps: true
  }
);

distributedLockSchema.index({ expiresAt: 1 });

const DistributedLock = mongoose.model('DistributedLock', distributedLockSchema);

/**
 * Attempts to acquire a distributed lease atomically.
 * Succeeds if the lock does not exist or its previous lease has expired.
 */
const acquireLease = async (lockKey, holderId, ttlMs = 5 * 60 * 1000) => {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);

  try {
    const doc = await DistributedLock.findOneAndUpdate(
      {
        lockKey,
        $or: [{ expiresAt: { $lte: now } }, { holderId }]
      },
      {
        $set: {
          holderId,
          acquiredAt: now,
          expiresAt
        },
        $setOnInsert: { lockKey }
      },
      { upsert: true, new: true }
    );
    return Boolean(doc && doc.holderId === holderId);
  } catch (err) {
    // E11000 duplicate key means another worker inserted concurrently
    if (err && err.code === 11000) {
      return false;
    }
    throw err;
  }
};

/**
 * Renews an active distributed lease ONLY if it is still held by `holderId`
 * and has not yet expired. Never creates a new lock or steals another holder's lock.
 */
const renewLease = async (lockKey, holderId, ttlMs = 5 * 60 * 1000) => {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ttlMs);

  const doc = await DistributedLock.findOneAndUpdate(
    {
      lockKey,
      holderId,
      expiresAt: { $gt: now }
    },
    {
      $set: { expiresAt }
    },
    { new: true }
  );
  return Boolean(doc && doc.holderId === holderId);
};

const releaseLease = async (lockKey, holderId) => {
  const res = await DistributedLock.deleteOne({ lockKey, holderId });
  return Boolean(res && res.deletedCount > 0);
};

module.exports = {
  DistributedLock,
  acquireLease,
  renewLease,
  releaseLease
};
