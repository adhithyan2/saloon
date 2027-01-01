const mongoose = require('mongoose');

/**
 * Atomic per-business sequences (Phase 0).
 * One document per (business, key), e.g. key = "token:2027-01-01" (IST day).
 * Tokens are issued with findOneAndUpdate($inc) so concurrent queue joins,
 * walk-ins and check-ins can never receive the same number.
 */
const counterSchema = new mongoose.Schema({
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  key: { type: String, required: true },
  seq: { type: Number, default: 0 },
}, { timestamps: true });

counterSchema.index({ business: 1, key: 1 }, { unique: true });

module.exports = mongoose.model('Counter', counterSchema);
