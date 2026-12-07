/**
 * src/utils/counter.js
 * 
 * Purpose:
 * Provides an atomic sequence generator using MongoDB's `findOneAndUpdate`.
 * Guaranteed to generate unique, strictly incrementing numbers starting at a configurable base,
 * preventing race conditions even when multiple requests arrive concurrently.
 * Reused across report IDs (starts at 1001) and tickets (starts at 9001).
 */

const mongoose = require('mongoose');

// Schema for tracking sequential numbers per counter name
const counterSchema = new mongoose.Schema({
  name: {
    type: String,
    required: true,
    unique: true
  },
  seq: {
    type: Number,
    default: 0
  }
});

const Counter = mongoose.model('Counter', counterSchema);

/**
 * Atomically increments and returns the next sequence number for a given name.
 * Supports an optional Mongoose ClientSession so counter increments participate
 * in multi-document ACID transactions (rolling back cleanly on abort).
 *
 * @param {string} name - Identifier for the counter (e.g. 'reports', 'tickets', 'audit')
 * @param {number} [startingValue=1001] - Minimum baseline number to start the counter sequence
 * @param {Object} [options] - Optional execution options
 * @param {import('mongoose').ClientSession|null} [options.session=null]
 * @returns {Promise<number>} - Next unique sequence number
 */
const nextSequence = async (name, startingValue = 1001, { session = null } = {}) => {
  const opts = { new: true, upsert: true, ...(session ? { session } : {}) };

  // Atomically increment the sequence counter, creating the document if it doesn't exist
  let counter = await Counter.findOneAndUpdate(
    { name },
    { $inc: { seq: 1 } },
    opts
  );

  // If this counter was newly initialized (below startingValue), set it to startingValue
  if (counter.seq < startingValue) {
    const bumpOpts = { new: true, ...(session ? { session } : {}) };
    counter = (await Counter.findOneAndUpdate(
      { name, seq: { $lt: startingValue } },
      { $set: { seq: startingValue } },
      bumpOpts
    )) || counter;
  }

  return counter.seq;
};

module.exports = {
  Counter,
  nextSequence
};
