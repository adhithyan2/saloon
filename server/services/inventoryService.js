const mongoose = require('mongoose');
const Product = require('../models/Product');
const StockMovement = require('../models/StockMovement');
const { createInAppNotification } = require('./notificationService');

/**
 * Phase 6 inventory. Product.stockQty is a cached balance; every change
 * goes through applyStockMovement() which (a) updates stockQty atomically
 * with a non-negative guard, (b) appends a StockMovement ledger row with
 * stockAfter, and (c) alerts the owner in-app when stock CROSSES the
 * reorder level (above -> at/below), not on every sale below it.
 *
 * Bill stock: product items decrement when the bill is created/finalised
 * (retail product leaves with the customer at billing, paid or due).
 * syncBillStock() reconciles desired vs already-applied (from the ledger)
 * so edits before payment, void, and full refund restore exactly once and
 * re-running sync is a no-op. Partial refunds do not restore stock (the
 * product was not returned); a full refund (collected back to zero)
 * restores it.
 */

function inventoryError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const isLowStock = (product) =>
  Boolean(product?.isActive !== false)
  && Number(product?.reorderLevel || 0) > 0
  && Number(product?.stockQty || 0) <= Number(product.reorderLevel);

async function notifyLowStock(business, product, deps = {}) {
  const notify = deps.notifyOwner || (async ({ business: biz, product: prod }) => {
    if (!biz?.owner) return null;
    return createInAppNotification({
      user: { _id: biz.owner },
      title: 'Low stock alert',
      message: `${prod.name} is low: ${prod.stockQty} ${prod.unit || 'piece'} left (reorder at ${prod.reorderLevel}).`,
      type: 'system',
      data: { kind: 'low_stock', product: String(prod._id), business: String(biz._id) },
    });
  });
  try {
    await notify({ business, product });
  } catch { /* alerts must never block stock/billing */ }
}

/**
 * Apply one signed movement. qtyDelta negative = stock out.
 * Throws 400 on insufficient stock unless allowNegative (explicit owner
 * override for adjustments). Returns { product, movement, lowStockAlert }.
 */
async function applyStockMovement({
  business, productId, type, qtyDelta, note = '', user = null,
  refBill = null, allowNegative = false,
}, deps = {}) {
  const ProductModel = deps.ProductModel || Product;
  const StockMovementModel = deps.StockMovementModel || StockMovement;
  const delta = Number(qtyDelta);
  if (!Number.isInteger(delta) || delta === 0) {
    throw inventoryError('Stock quantity must be a non-zero whole number');
  }
  if (!['purchase', 'sale', 'consumption', 'adjustment'].includes(type)) {
    throw inventoryError('Movement type must be purchase, sale, consumption or adjustment');
  }

  const before = await ProductModel.findOne({ _id: productId, business: business._id });
  if (!before) throw inventoryError('Product not found for this business', 404);
  const beforeQty = Number(before.stockQty || 0);
  if (!allowNegative && beforeQty + delta < 0) {
    throw inventoryError(
      `Not enough stock for ${before.name}: ${beforeQty} available, ${-delta} requested`
    );
  }

  let product;
  const atomicAvailable = typeof ProductModel.findOneAndUpdate === 'function'
    && (deps.ProductModel || mongoose.connection?.readyState === 1);
  if (atomicAvailable) {
    const guard = allowNegative ? {} : { stockQty: { $gte: -delta } };
    product = await ProductModel.findOneAndUpdate(
      { _id: productId, business: business._id, ...guard },
      { $inc: { stockQty: delta } },
      { new: true }
    );
    if (!product) {
      throw inventoryError(`Not enough stock for ${before.name}: stock changed, please retry`);
    }
  } else {
    // In-process fakes (tests): mutate the fetched document.
    before.stockQty = beforeQty + delta;
    if (typeof before.save === 'function') await before.save();
    product = before;
  }

  let movement = null;
  const dbReady = deps.StockMovementModel || mongoose.connection?.readyState === 1;
  if (dbReady && typeof StockMovementModel.create === 'function') {
    movement = await StockMovementModel.create({
      business: business._id,
      product: product._id,
      type,
      qtyDelta: delta,
      stockAfter: product.stockQty,
      refBill: refBill || null,
      note: String(note || '').slice(0, 300),
      createdBy: user?._id || null,
    });
  }

  const crossed = Number(before.reorderLevel || 0) > 0
    && beforeQty > Number(before.reorderLevel)
    && Number(product.stockQty) <= Number(product.reorderLevel ?? before.reorderLevel);
  if (crossed && product.isActive !== false) {
    await notifyLowStock(business, product, deps);
  }
  return { product, movement, lowStockAlert: crossed };
}

/** Desired product quantities held by a bill (0 when void / fully refunded). */
function desiredBillStock(bill, payments = []) {
  if (!bill || bill.status === 'void') return new Map();
  const refunded = payments
    .filter((p) => p.kind === 'refund' && p.status === 'refunded')
    .reduce((s, p) => s + (p.amountPaise || 0), 0);
  const collectedNet = (bill.advanceAdjustedPaise || 0) + (bill.amountPaidPaise || 0);
  if (refunded > 0 && collectedNet <= 0) return new Map(); // fully refunded: returned
  const desired = new Map();
  for (const item of bill.items || []) {
    if (item.kind !== 'product' || !item.refId) continue;
    const key = String(item.refId);
    desired.set(key, (desired.get(key) || 0) + (item.qty || 0));
  }
  return desired;
}

/**
 * Reconcile a bill's product stock with the ledger. Idempotent: applied
 * quantity is derived from StockMovement rows for this bill, so void /
 * refund / edit restore or adjust exactly once.
 */
async function syncBillStock({ bill, business, user = null, payments = [] }, deps = {}) {
  const StockMovementModel = deps.StockMovementModel || StockMovement;
  const desired = desiredBillStock(bill, payments);
  const applied = new Map();
  const dbReady = deps.StockMovementModel || mongoose.connection?.readyState === 1;
  if (dbReady && typeof StockMovementModel.find === 'function') {
    const query = StockMovementModel.find({ business: business._id, refBill: bill._id });
    const rows = (!Array.isArray(query) && typeof query?.sort === 'function'
      ? await query.sort({ createdAt: 1 }) : await query) || [];
    for (const row of rows) {
      const key = String(row.product);
      applied.set(key, (applied.get(key) || 0) - (row.qtyDelta || 0));
    }
  } else if (bill._stockApplied) {
    // No ledger available (unit tests without DB): remember on the doc.
    for (const [k, v] of Object.entries(bill._stockApplied)) applied.set(k, v);
  }

  const productIds = new Set([...desired.keys(), ...applied.keys()]);
  const results = [];
  for (const productId of productIds) {
    const delta = (desired.get(productId) || 0) - (applied.get(productId) || 0);
    if (delta === 0) continue;
    const result = await applyStockMovement({
      business,
      productId,
      type: delta > 0 ? 'sale' : 'adjustment',
      qtyDelta: -delta,
      note: delta > 0 ? `Sold on bill ${bill.invoiceNo}` : `Restored from bill ${bill.invoiceNo}`,
      user,
      refBill: bill._id,
      allowNegative: delta < 0, // restoring stock can never go negative
    }, deps);
    results.push(result);
  }
  bill._stockApplied = Object.fromEntries(desired);
  return results;
}

/** Billing must never fail silently on stock: surface, but don't crash. */
async function syncBillStockSafe(args, deps = {}) {
  try {
    return await syncBillStock(args, deps);
  } catch (err) {
    if (err && err.status) throw err; // e.g. insufficient stock: caller decides
    console.error('Bill stock sync error:', err.message);
    return [];
  }
}

module.exports = {
  inventoryError,
  isLowStock,
  applyStockMovement,
  desiredBillStock,
  syncBillStock,
  syncBillStockSafe,
};
