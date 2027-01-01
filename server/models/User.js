const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema({
  name: { type: String, required: true, trim: true },
  email: { type: String, required: true, unique: true, lowercase: true, trim: true },
  password: { type: String, required: true, minlength: 8 },
  role: { type: String, enum: ['customer', 'business', 'admin', 'staff'], default: 'customer' },
  // Phase 2: barber login link. A staff User belongs to exactly one
  // business and one Business.staff subdocument (staffId). Owner-created
  // only; registration can never self-select the staff role.
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', default: null },
  staffId: { type: mongoose.Schema.Types.ObjectId, default: null },
  phone: { type: String, default: '' },
  phoneVerified: { type: Boolean, default: false },
  phoneOtp: { type: String, default: '' },
  phoneOtpExpires: { type: Date, default: null },
  phoneOtpAttempts: { type: Number, default: 0 },
  pushTokens: [{
    token: { type: String, required: true },
    platform: { type: String, enum: ['expo', 'web'], default: 'expo' },
    deviceName: { type: String, default: '' },
    createdAt: { type: Date, default: Date.now },
  }],
  location: { type: mongoose.Schema.Types.Mixed, default: null },
  avatar: { type: String, default: '' },
  vibrationPreference: { type: Boolean, default: true },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });

userSchema.pre('save', async function() {
  if (!this.isModified('password')) return;
  this.password = await bcrypt.hash(this.password, 12);
});

userSchema.methods.comparePassword = async function(candidatePassword) {
  return bcrypt.compare(candidatePassword, this.password);
};

userSchema.methods.toJSON = function() {
  const obj = this.toObject();
  delete obj.password;
  delete obj.phoneOtp;
  delete obj.phoneOtpExpires;
  delete obj.phoneOtpAttempts;
  delete obj.pushTokens;
  return obj;
};

// One login per staff subdocument (partial: non-staff users have no staffId).
userSchema.index(
  { business: 1, staffId: 1 },
  { unique: true, partialFilterExpression: { staffId: { $type: 'objectId' } } }
);

module.exports = mongoose.model('User', userSchema);
