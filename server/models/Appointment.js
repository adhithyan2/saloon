const mongoose = require('mongoose');

const appointmentSchema = new mongoose.Schema({
  // Guest bookings have no account: user is null and identity is the
  // customerName/customerPhone + customerProfile snapshot below.
  user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  // Legacy service name string (kept for historical records / existing readers).
  service: { type: String, required: true },
  // Phase 0 schema repair: fields the code already wrote but Mongoose strict
  // mode silently dropped. All optional/defaulted for backward compatibility.
  serviceId: { type: mongoose.Schema.Types.ObjectId },
  serviceName: { type: String, default: '' },
  // Haircut-style snapshot (config/haircutStyles.js catalogue id/name/
  // image copied at booking time; '' = no style picked). Additive:
  // legacy bookings simply have no style.
  styleId: { type: String, default: '' },
  styleName: { type: String, default: '' },
  styleImage: { type: String, default: '' },
  // Customer selfie shared ONLY with explicit consent in the style
  // finder ('' = not shared; photo stayed on the customer's device).
  customerPhotoUrl: { type: String, default: '' },
  priceSnapshot: { type: Number },
  durationSnapshot: { type: Number },
  staffId: { type: mongoose.Schema.Types.ObjectId },
  staffName: { type: String, default: '' },
  date: { type: Date, required: true },
  timeSlot: { type: String, required: true },
  // Issued at queue entry. Guest slot bookings enter that date's queue
  // immediately, so they carry their token from booking time.
  tokenNumber: { type: Number, default: null },
  bookingType: { type: String, enum: ['today', 'advance'], default: 'advance' },
  status: {
    type: String,
    // 'scheduled' was assigned by payment code but never in this enum;
    // advance bookings are 'confirmed' with a future date (Phase 0).
    enum: ['pending', 'confirmed', 'check_in_requested', 'checked_in', 'completed', 'cancelled', 'skipped', 'no_show'],
    default: 'pending',
  },
  checkInRequestedAt: { type: Date },
  checkedInAt: { type: Date },
  // Phase 3 late / no-show bookkeeping.
  noShowAt: { type: Date, default: null },
  checkedInLate: { type: Boolean, default: false },
  lateByMin: { type: Number, default: 0 },
  expectedStartTime: { type: String, default: '' },
  expectedEndTime: { type: String, default: '' },
  arrivalWindowStart: { type: Date },
  reminderSentAt: { type: Date, default: null },
  // Payment / advance state (manual UPI flow). Previously unpersisted.
  paymentStatus: {
    type: String,
    enum: ['none', 'pending', 'paid', 'unpaid', 'failed', 'refunded'],
    default: 'none',
  },
  paymentMethod: { type: String, default: '' },
  paymentTransactionId: { type: String, default: '' },
  paymentInitiatedAt: { type: Date },
  paidAt: { type: Date },
  advanceAmount: { type: Number, default: 0 },
  amount: { type: Number, default: 0 },
  notes: { type: String, default: '' },
  // Phase 1 additive: source + customer snapshot + paise price snapshot.
  // priceSnapshot (rupees, legacy) is kept in sync; new code reads Paise.
  source: { type: String, enum: ['online', 'walkin', 'phone', 'owner'], default: 'online' },
  customerProfile: { type: mongoose.Schema.Types.ObjectId, ref: 'CustomerProfile', default: null },
  customerName: { type: String, default: '' },
  customerPhone: { type: String, default: '' },
  priceSnapshotPaise: {
    type: Number,
    validate: { validator: (v) => v == null || (Number.isInteger(v) && v >= 0), message: 'priceSnapshotPaise must be a non-negative integer' },
  },
}, { timestamps: true });

appointmentSchema.index({ user: 1, date: -1 });
appointmentSchema.index({ business: 1, status: 1 });
appointmentSchema.index({ business: 1, date: 1 });

module.exports = mongoose.model('Appointment', appointmentSchema);
