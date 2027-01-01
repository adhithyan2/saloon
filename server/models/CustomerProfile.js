const mongoose = require('mongoose');
const { paiseField } = require('../utils/money');

/**
 * Salon-side customer record (Phase 1 foundation; directory UI is Phase 5).
 * One profile per (business, phone) when a phone is known — walk-ins and
 * registered users merge onto the same profile by phone. Aggregates are
 * maintained by later phases on bill/visit completion.
 */
const customerProfileSchema = new mongoose.Schema({
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  name: { type: String, required: true, trim: true },
  // Normalised digits (see utils/phone usage in later phases); '' = unknown.
  phone: { type: String, default: '', trim: true },
  notes: { type: String, default: '' },
  preferences: { type: String, default: '' },
  tags: [{ type: String, trim: true }],
  visitCount: { type: Number, default: 0, min: 0 },
  totalSpendPaise: paiseField(),
  lastVisitAt: { type: Date, default: null },
  noShowCount: { type: Number, default: 0, min: 0 },
}, { timestamps: true });

// Unique per business only when a phone is present (partial index), so
// phone-less walk-in profiles never collide with each other.
customerProfileSchema.index(
  { business: 1, phone: 1 },
  { unique: true, partialFilterExpression: { phone: { $type: 'string', $gt: '' } } }
);
customerProfileSchema.index({ business: 1, name: 1 });
customerProfileSchema.index({ business: 1, user: 1 });

module.exports = mongoose.model('CustomerProfile', customerProfileSchema);
