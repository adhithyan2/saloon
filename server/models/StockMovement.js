const mongoose = require('mongoose');

/**
 * Stock ledger entry (Phase 1 foundation; inventory flows are Phase 6).
 * qtyDelta is signed: purchase/adjustment-in positive, sale/consumption
 * negative. Product.stockQty is updated atomically alongside the insert
 * by the Phase 6 service layer.
 */
const stockMovementSchema = new mongoose.Schema({
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  product: { type: mongoose.Schema.Types.ObjectId, ref: 'Product', required: true },
  type: {
    type: String,
    enum: ['purchase', 'sale', 'consumption', 'adjustment'],
    required: true,
  },
  qtyDelta: {
    type: Number,
    required: true,
    validate: { validator: (v) => v !== 0, message: 'qtyDelta cannot be zero' },
  },
  // Balance after this movement, when recorded by the service layer.
  stockAfter: { type: Number, default: null },
  refBill: { type: mongoose.Schema.Types.ObjectId, ref: 'Bill', default: null },
  note: { type: String, default: '' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true });

stockMovementSchema.index({ business: 1, product: 1, createdAt: -1 });
stockMovementSchema.index({ business: 1, createdAt: -1 });

module.exports = mongoose.model('StockMovement', stockMovementSchema);
