const mongoose = require('mongoose');
const { paiseField } = require('../utils/money');

/**
 * Payment ledger (Phase 1 foundation; recording flows are Phase 4).
 * Money truth lives here; Bill/Appointment paymentStatus fields are
 * denormalised caches. amountPaise is always positive — direction is
 * expressed by `kind` (refund = money back to the customer).
 */
const paymentSchema = new mongoose.Schema({
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  bill: { type: mongoose.Schema.Types.ObjectId, ref: 'Bill', default: null },
  appointment: { type: mongoose.Schema.Types.ObjectId, ref: 'Appointment', default: null },
  queue: { type: mongoose.Schema.Types.ObjectId, ref: 'Queue', default: null },
  customerProfile: { type: mongoose.Schema.Types.ObjectId, ref: 'CustomerProfile', default: null },
  kind: { type: String, enum: ['advance', 'bill', 'refund'], required: true },
  method: { type: String, enum: ['cash', 'upi', 'card', 'other'], required: true },
  amountPaise: paiseField({ required: true }),
  // UPI transaction id / card reference, as submitted by the customer.
  reference: { type: String, default: '', trim: true },
  status: {
    type: String,
    enum: ['pending', 'verified', 'failed', 'refunded'],
    default: 'pending',
  },
  receivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  verifiedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  verifiedAt: { type: Date, default: null },
  notes: { type: String, default: '' },
}, { timestamps: true });

paymentSchema.index({ business: 1, createdAt: -1 });
paymentSchema.index({ business: 1, status: 1, createdAt: -1 });
paymentSchema.index({ bill: 1 });
paymentSchema.index({ appointment: 1 });

module.exports = mongoose.model('Payment', paymentSchema);
