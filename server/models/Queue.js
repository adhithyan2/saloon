const mongoose = require('mongoose');

const queueSchema = new mongoose.Schema({
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  appointment: { type: mongoose.Schema.Types.ObjectId, ref: 'Appointment' },
  walkInName: { type: String, default: '' },
  tokenNumber: { type: Number, required: true },
  queueDate: { type: Date, required: true },
  status: {
    type: String,
    enum: ['waiting', 'called', 'in_service', 'completed', 'skipped', 'no_show', 'cancelled'],
    default: 'waiting',
  },
  position: { type: Number },
  estimatedWaitTime: { type: Number, default: 0 },
  calledAt: { type: Date },
  completedAt: { type: Date },
  // Phase 0: CompleteModal paid/unpaid decision must persist even for
  // walk-ins (which have no Appointment). Mirrored onto Appointment when linked.
  paymentStatus: {
    type: String,
    enum: ['none', 'pending', 'paid', 'unpaid', 'failed', 'refunded'],
    default: 'none',
  },
  paymentMethod: { type: String, default: '' },
  paidAt: { type: Date },
  // Phase 1 additive snapshots: copied at queue entry so later service /
  // price / staff edits never rewrite a live or historical queue entry.
  serviceId: { type: mongoose.Schema.Types.ObjectId, default: null },
  serviceName: { type: String, default: '' },
  priceSnapshotPaise: {
    type: Number,
    validate: { validator: (v) => v == null || (Number.isInteger(v) && v >= 0), message: 'priceSnapshotPaise must be a non-negative integer' },
  },
  durationSnapshot: { type: Number },
  staffId: { type: mongoose.Schema.Types.ObjectId, default: null },
  staffName: { type: String, default: '' },
  phone: { type: String, default: '' },
  customerProfile: { type: mongoose.Schema.Types.ObjectId, ref: 'CustomerProfile', default: null },
  source: { type: String, enum: ['online', 'walkin', 'phone', 'owner'], default: 'online' },
  startedAt: { type: Date, default: null },
  // Phase 3 service tracking + late/no-show bookkeeping.
  actualDurationMin: { type: Number, default: null },
  skippedAt: { type: Date, default: null },
  noShowAt: { type: Date, default: null },
  requeueCount: { type: Number, default: 0 },
  // Appointment slot snapshot so queue ordering (appointment_priority)
  // never needs a join; walk-ins leave these empty.
  appointmentDate: { type: Date, default: null },
  appointmentTimeSlot: { type: String, default: '' },
  checkedInLate: { type: Boolean, default: false },
  lateByMin: { type: Number, default: 0 },
  bill: { type: mongoose.Schema.Types.ObjectId, ref: 'Bill', default: null },
}, { timestamps: true });

// Phase 0: one token number per business per day, enforced by the database.
// Run scripts/cleanup-duplicate-tokens.js (dry-run first) before deploying
// against a database that may already contain duplicate tokens.
queueSchema.index({ business: 1, queueDate: 1, tokenNumber: 1 }, { unique: true });
queueSchema.index({ business: 1, queueDate: 1, status: 1 });
queueSchema.index({ user: 1, queueDate: 1, status: 1 });
queueSchema.index({ appointment: 1 });

module.exports = mongoose.model('Queue', queueSchema);
