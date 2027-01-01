const mongoose = require('mongoose');

/**
 * Review (Phase 5): one per completed visit (visitKey), publicly visible
 * unless the owner hides it, with an owner reply. Legacy seeded reviews
 * have no visitKey and stay visible.
 */
const reviewSchema = new mongoose.Schema({
  // Guest reviews have no account: user is null, identity is the
  // phone-verified completed visit + customerName/customerProfile.
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  customerName: { type: String, default: '', trim: true, maxlength: 80 },
  customerProfile: { type: mongoose.Schema.Types.ObjectId, ref: 'CustomerProfile', default: null },
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  rating: { type: Number, required: true, min: 1, max: 5 },
  comment: { type: String, default: '', maxlength: 1000 },
  appointment: { type: mongoose.Schema.Types.ObjectId, ref: 'Appointment', default: null },
  queue: { type: mongoose.Schema.Types.ObjectId, ref: 'Queue', default: null },
  bill: { type: mongoose.Schema.Types.ObjectId, ref: 'Bill', default: null },
  barberId: { type: mongoose.Schema.Types.ObjectId, default: null },
  barberName: { type: String, default: '' },
  // 'queue:<id>' or 'appointment:<id>' — enforces once-per-visit.
  visitKey: { type: String, default: null },
  isHidden: { type: Boolean, default: false },
  reply: {
    text: { type: String, default: '', maxlength: 1000 },
    at: { type: Date, default: null },
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  },
}, { timestamps: true });

reviewSchema.index(
  { visitKey: 1 },
  { unique: true, partialFilterExpression: { visitKey: { $type: 'string' } } }
);
reviewSchema.index({ business: 1, createdAt: -1 });
reviewSchema.index({ business: 1, user: 1 });

module.exports = mongoose.model('Review', reviewSchema);
