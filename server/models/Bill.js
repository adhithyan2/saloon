const mongoose = require('mongoose');
const { paiseField } = require('../utils/money');

/**
 * Bill / invoice (Phase 1 foundation; billing flow + UI are Phase 4).
 * All money is integer paise (utils/money.js). Items snapshot name + price
 * at billing time so later price edits never rewrite history.
 * invoiceNo is allocated from the Counter collection (key 'invoice')
 * with the business settings.invoicePrefix, unique per business.
 */
const billItemSchema = new mongoose.Schema({
  kind: { type: String, enum: ['service', 'product'], required: true },
  // Service subdocument _id or Product _id, depending on kind.
  refId: { type: mongoose.Schema.Types.ObjectId, default: null },
  name: { type: String, required: true, trim: true },
  qty: { type: Number, default: 1, min: 1 },
  unitPricePaise: paiseField(),
  amountPaise: paiseField(),
  // Barber (Business.staff subdocument _id) who did this service, if known.
  barberId: { type: mongoose.Schema.Types.ObjectId, default: null },
  barberName: { type: String, default: '' },
}, { _id: true });

const billSchema = new mongoose.Schema({
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  invoiceNo: { type: String, required: true, trim: true },
  customer: {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    profile: { type: mongoose.Schema.Types.ObjectId, ref: 'CustomerProfile', default: null },
    name: { type: String, default: '' },
    phone: { type: String, default: '' },
  },
  items: { type: [billItemSchema], default: [] },
  subtotalPaise: paiseField(),
  discountPaise: paiseField(),
  taxPercent: { type: Number, default: 0, min: 0, max: 100 },
  taxAmountPaise: paiseField(),
  totalPaise: paiseField(),
  advanceAdjustedPaise: paiseField(),
  amountPaidPaise: paiseField(),
  balanceDuePaise: paiseField(),
  status: { type: String, enum: ['draft', 'paid', 'partial', 'void'], default: 'draft' },
  queue: { type: mongoose.Schema.Types.ObjectId, ref: 'Queue', default: null },
  appointment: { type: mongoose.Schema.Types.ObjectId, ref: 'Appointment', default: null },
  barberId: { type: mongoose.Schema.Types.ObjectId, default: null },
  barberName: { type: String, default: '' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  notes: { type: String, default: '' },
}, { timestamps: true });

billSchema.index({ business: 1, invoiceNo: 1 }, { unique: true });
billSchema.index({ business: 1, createdAt: -1 });
billSchema.index({ business: 1, status: 1, createdAt: -1 });
billSchema.index({ 'customer.profile': 1, createdAt: -1 });

module.exports = mongoose.model('Bill', billSchema);
