const mongoose = require('mongoose');

const DAY_KEYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

const dayAvailabilitySchema = new mongoose.Schema(
  {
    open: { type: String, default: '09:00' },
    close: { type: String, default: '17:00' },
    off: { type: Boolean, default: false },
    breakStart: { type: String, default: '' },
    breakEnd: { type: String, default: '' },
  },
  { _id: false }
);

const staffSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  image: { type: String, default: '' },
  role: { type: String, default: '' },
  phone: { type: String, default: '' },
  services: [{ type: mongoose.Schema.Types.ObjectId }],
  // Phase 2: specific dates off (holidays/leave), IST calendar keys.
  holidays: [{ type: String, trim: true }],
  // Phase 6: per-barber commission % override; null = business setting.
  commissionPercent: { type: Number, default: null, min: 0, max: 100 },
  isActive: { type: Boolean, default: true },
  availability: {
    monday: { type: dayAvailabilitySchema, default: () => ({}) },
    tuesday: { type: dayAvailabilitySchema, default: () => ({}) },
    wednesday: { type: dayAvailabilitySchema, default: () => ({}) },
    thursday: { type: dayAvailabilitySchema, default: () => ({}) },
    friday: { type: dayAvailabilitySchema, default: () => ({}) },
    saturday: { type: dayAvailabilitySchema, default: () => ({}) },
    sunday: { type: dayAvailabilitySchema, default: () => ({}) },
  },
}, { timestamps: true });

const businessSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  name: { type: String, required: true, trim: true },
  description: { type: String, default: '' },
  category: { type: String, required: true, lowercase: true, trim: true },
  subcategory: { type: String, default: '', lowercase: true, trim: true },
  address: { type: String, default: '' },
  city: { type: String, default: '' },
  state: { type: String, default: '' },
  pincode: { type: String, default: '' },
  website: { type: String, default: '' },
  logo: { type: String, default: '' },
  coverImage: { type: String, default: '' },
  location: {
    type: { type: String, enum: ['Point'], default: 'Point' },
    coordinates: { type: [Number] },
  },
  phone: { type: String, default: '' },
  email: { type: String, default: '' },
  services: [{
    name: { type: String, required: true, trim: true, maxlength: 120 },
    // Phase 1 hardening: sane ranges (price is rupees, legacy unit).
    duration: { type: Number, default: 30, min: 5, max: 480 },
    price: { type: Number, default: 0, min: 0, max: 100000 },
    isAvailable: { type: Boolean, default: true },
    description: { type: String, default: '' },
    staff: [{ type: String, default: '' }],
  }],
  timeSlots: { open: String, close: String, interval: { type: Number, default: 30 } },
  openingHours: [{
    day: { type: String, default: '' },
    open: { type: String, default: '09:00' },
    close: { type: String, default: '17:00' },
    closed: { type: Boolean, default: false },
  }],
  avgServiceTime: { type: Number },
  staff: { type: [staffSchema], default: [] },
  payments: {
    requirePayment: { type: Boolean, default: false },
    advanceAmount: { type: Number, default: 0 },
    advanceType: { type: String, enum: ['fixed', 'percentage'], default: 'fixed' },
    paymentMode: {
      type: String,
      enum: ['online', 'pay_at_business', 'both'],
      default: 'both',
    },
    upiId: { type: String, default: '' },
    paymentQr: { type: String, default: '' },
  },
  queueSettings: {
    tokenPrefix: { type: String, default: 'Q' },
    maxDailyTokens: { type: Number, default: 100 },
    autoAssignToken: { type: Boolean, default: true },
    maxQueuePerCustomer: { type: Number, default: 1 },
    noShowTimeoutMin: { type: Number, default: 0 },
    // Phase 3: server-side queue pause (was local UI state only).
    // maxDailyTokens / maxQueuePerCustomer: 0 = unlimited.
    isPaused: { type: Boolean, default: false },
    pausedAt: { type: Date, default: null },
  },
  // Phase 1 salon settings (additive; defaults apply to legacy documents).
  // taxPercent: GST % applied on bills (0 = no tax until owner configures).
  // invoicePrefix/tokenPrefix: display prefixes, e.g. INV-0001 / T-12.
  // queueSettings.tokenPrefix remains for backward compatibility.
  settings: {
    timezone: { type: String, default: 'Asia/Kolkata' },
    taxPercent: { type: Number, default: 0, min: 0, max: 100 },
    invoicePrefix: { type: String, default: 'INV-', trim: true, maxlength: 12 },
    tokenPrefix: { type: String, default: 'T-', trim: true, maxlength: 12 },
    queueMergePolicy: {
      type: String,
      enum: ['token_order', 'appointment_priority', 'barber_fairness'],
      default: 'token_order',
    },
    commissionPercent: { type: Number, default: 0, min: 0, max: 100 },
  },
  appointmentSettings: {
    gracePeriodMin: { type: Number, default: 10 },
    advanceBookingEnabled: { type: Boolean, default: true },
    maxAdvanceBookingDays: { type: Number, default: 30 },
  },
  facilities: [{
    type: String,
    trim: true,
  }],
  gallery: [{
    url: { type: String, default: '' },
    caption: { type: String, default: '' },
  }],
  // Maintained from visible reviews (Phase 5 customerService).
  rating: { type: Number, default: 0 },
  reviewCount: { type: Number, default: 0, min: 0 },
  isActive: { type: Boolean, default: true },
  businessStatus: {
    type: String,
    enum: ['active', 'inactive', 'temporarily_closed'],
    default: 'active',
  },
  approvalStatus: {
    type: String,
    enum: ['pending', 'approved', 'rejected'],
    default: 'approved',
  },
}, { timestamps: true });

businessSchema.index({ location: '2dsphere' });
businessSchema.index({ owner: 1 });

module.exports = mongoose.model('Business', businessSchema);
module.exports.DAY_KEYS = DAY_KEYS;
