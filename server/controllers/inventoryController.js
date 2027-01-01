const Product = require('../models/Product');
const StockMovement = require('../models/StockMovement');
const { rupeesToPaise, isValidPaise } = require('../utils/money');
const { applyStockMovement, isLowStock } = require('../services/inventoryService');

/**
 * Phase 6 inventory (owner-only). Stock changes always go through
 * applyStockMovement so Product.stockQty and the StockMovement ledger
 * stay reconciled; opening stock is recorded as a purchase movement.
 */

function fail(res, err) {
  if (err && err.status) return res.status(err.status).json({ message: err.message });
  throw err;
}

const productView = (p) => {
  const plain = p && typeof p.toObject === 'function' ? p.toObject() : { ...p };
  return { ...plain, lowStock: isLowStock(plain) };
};

function parseProductBody(body = {}, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name) return { error: 'Product name is required' };
    if (name.length > 120) return { error: 'Product name must be at most 120 characters' };
    out.name = name;
  }
  if (body.sku !== undefined) out.sku = String(body.sku || '').trim().slice(0, 60);
  if (body.unit !== undefined) out.unit = String(body.unit || 'piece').trim().slice(0, 30) || 'piece';
  for (const [paiseKey, rupeeKey] of [
    ['purchasePricePaise', 'purchasePrice'],
    ['salePricePaise', 'salePrice'],
  ]) {
    if (body[paiseKey] !== undefined || body[rupeeKey] !== undefined) {
      const value = body[paiseKey] != null ? Number(body[paiseKey]) : rupeesToPaise(body[rupeeKey]);
      if (!isValidPaise(value)) return { error: `${rupeeKey} must be a non-negative amount` };
      out[paiseKey] = value;
    }
  }
  if (body.reorderLevel !== undefined) {
    const level = Number(body.reorderLevel);
    if (!Number.isInteger(level) || level < 0 || level > 100000) {
      return { error: 'Reorder level must be a whole number 0 or more' };
    }
    out.reorderLevel = level;
  }
  if (body.isActive !== undefined) out.isActive = Boolean(body.isActive);
  return { value: out };
}

async function loadProduct(req, res) {
  const product = await Product.findById(req.params.id);
  if (!product) {
    res.status(404).json({ message: 'Product not found' });
    return null;
  }
  if (String(product.business) !== String(req.business._id)) {
    res.status(403).json({ message: 'Not authorized for this product' });
    return null;
  }
  return product;
}

/** GET /business/products?lowStock=1&search= */
exports.listProducts = async (req, res, next) => {
  try {
    let query = Product.find({ business: req.business._id });
    if (typeof query?.sort === 'function') query = query.sort({ name: 1 });
    let products = ((await query) || []).map(productView);
    if (req.query.search) {
      const term = String(req.query.search).trim().toLowerCase();
      products = products.filter((p) => p.name.toLowerCase().includes(term)
        || String(p.sku || '').toLowerCase().includes(term));
    }
    if (req.query.lowStock === '1') products = products.filter((p) => p.lowStock);
    return res.json({
      products,
      lowStock: products.filter((p) => p.lowStock),
      lowStockCount: products.filter((p) => p.lowStock).length,
    });
  } catch (err) {
    return next(err);
  }
};

/** POST /business/products — optional openingStock recorded as purchase. */
exports.createProduct = async (req, res, next) => {
  try {
    const { value, error } = parseProductBody(req.body || {});
    if (error) return res.status(400).json({ message: error });
    const openingStock = req.body?.openingStock == null ? 0 : Number(req.body.openingStock);
    if (!Number.isInteger(openingStock) || openingStock < 0) {
      return res.status(400).json({ message: 'Opening stock must be a whole number 0 or more' });
    }
    let product;
    try {
      product = await Product.create({ business: req.business._id, stockQty: 0, ...value });
    } catch (err) {
      if (err.code === 11000) return res.status(409).json({ message: 'A product with this SKU already exists' });
      throw err;
    }
    if (openingStock > 0) {
      const result = await applyStockMovement({
        business: req.business,
        productId: product._id,
        type: 'purchase',
        qtyDelta: openingStock,
        note: 'Opening stock',
        user: req.user,
      });
      product = result.product;
    }
    return res.status(201).json({ product: productView(product) });
  } catch (err) {
    return next(err);
  }
};

exports.updateProduct = async (req, res, next) => {
  try {
    const product = await loadProduct(req, res);
    if (!product) return undefined;
    const { value, error } = parseProductBody(req.body || {}, { partial: true });
    if (error) return res.status(400).json({ message: error });
    Object.assign(product, value);
    try {
      await product.save();
    } catch (err) {
      if (err.code === 11000) return res.status(409).json({ message: 'A product with this SKU already exists' });
      throw err;
    }
    return res.json({ product: productView(product) });
  } catch (err) {
    return next(err);
  }
};

/** DELETE = deactivate (history/movements must survive). */
exports.deleteProduct = async (req, res, next) => {
  try {
    const product = await loadProduct(req, res);
    if (!product) return undefined;
    product.isActive = false;
    await product.save();
    return res.json({ product: productView(product), message: 'Product deactivated' });
  } catch (err) {
    return next(err);
  }
};

/**
 * POST /business/products/:id/stock — purchase / consumption / adjustment.
 * Body: { type, qty (positive), note, allowNegative } — consumption is
 * recorded as stock-out; adjustment qty is signed via direction:'in'|'out'
 * or an explicit signed qtyDelta.
 */
exports.recordStockMovement = async (req, res, next) => {
  try {
    const product = await loadProduct(req, res);
    if (!product) return undefined;
    const body = req.body || {};
    const type = String(body.type || 'adjustment');
    let qtyDelta;
    if (body.qtyDelta != null) {
      qtyDelta = Number(body.qtyDelta);
    } else {
      const qty = Number(body.qty);
      if (!Number.isInteger(qty) || qty <= 0) {
        return res.status(400).json({ message: 'Quantity must be a positive whole number' });
      }
      qtyDelta = (type === 'consumption' || body.direction === 'out') ? -qty : qty;
    }
    const result = await applyStockMovement({
      business: req.business,
      productId: product._id,
      type,
      qtyDelta,
      note: body.note || '',
      user: req.user,
      allowNegative: Boolean(body.allowNegative),
    });
    return res.status(201).json({
      product: productView(result.product),
      movement: result.movement,
      lowStockAlert: result.lowStockAlert,
    });
  } catch (err) {
    if (err && err.status) return fail(res, err);
    return next(err);
  }
};

/** GET /business/products/:id/movements */
exports.listMovements = async (req, res, next) => {
  try {
    const product = await loadProduct(req, res);
    if (!product) return undefined;
    let query = StockMovement.find({ business: req.business._id, product: product._id });
    if (typeof query?.sort === 'function') query = query.sort({ createdAt: -1 });
    if (typeof query?.limit === 'function') query = query.limit(200);
    const movements = (await query) || [];
    return res.json({ product: productView(product), movements });
  } catch (err) {
    return next(err);
  }
};

exports.__test = { parseProductBody, productView };
