const mongoose = require('mongoose');
const { paiseField } = require('../utils/money');

/**
 * Retail/consumable product (Phase 1 foundation; inventory UI is Phase 6).
 * stockQty is a cached balance — every change must go through a
 * StockMovement so the ledger can be reconciled.
 */
const productSchema = new mongoose.Schema({
  business: { type: mongoose.Schema.Types.ObjectId, ref: 'Business', required: true },
  name: { type: String, required: true, trim: true },
  sku: { type: String, default: '', trim: true },
  unit: { type: String, default: 'piece', trim: true },
  purchasePricePaise: paiseField(),
  salePricePaise: paiseField(),
  stockQty: { type: Number, default: 0 },
  reorderLevel: { type: Number, default: 0, min: 0 },
  isActive: { type: Boolean, default: true },
}, { timestamps: true });

productSchema.index({ business: 1, name: 1 });
// SKU unique per business only when present.
productSchema.index(
  { business: 1, sku: 1 },
  { unique: true, partialFilterExpression: { sku: { $type: 'string', $gt: '' } } }
);

module.exports = mongoose.model('Product', productSchema);
