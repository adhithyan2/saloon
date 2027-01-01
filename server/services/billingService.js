const Bill = require('../models/Bill');
const Payment = require('../models/Payment');
const Counter = require('../models/Counter');
const Product = require('../models/Product');
const { rupeesToPaise, isValidPaise } = require('../utils/money');
const { normalizePhone } = require('./queueService');
const { syncBillStockSafe } = require('./inventoryService');

/**
 * Phase 4 billing core. All money math is integer paise; rupees exist only
 * at the boundary (legacy service prices, UI inputs converted by callers).
 * Models are injectable for unit tests (no live MongoDB in CI here).
 *
 * Money truth lives in Payment records:
 *  - kind 'advance' verified  -> adjusts into the bill (advanceAdjustedPaise)
 *  - kind 'bill'    verified  -> amountPaidPaise
 *  - kind 'refund'  refunded  -> subtracts from amountPaidPaise
 * Bill totals/status/balance are a denormalised cache recomputed from
 * items + payments by recomputeBill() after every money movement.
 */

const PAYMENT_METHODS = ['cash', 'upi', 'card', 'other'];

function billingError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const fmtPaise = (paise) => `₹${(Number(paise || 0) / 100).toFixed(2)}`;

/** Pure totals. Discount: explicit paise wins, else percent of subtotal. */
function computeTotals(items, { discountPaise, discountPercent, taxPercent = 0 } = {}) {
  const subtotalPaise = (items || []).reduce((sum, i) => sum + (i.amountPaise || 0), 0);
  let discount = 0;
  if (discountPaise != null && discountPaise !== '') {
    if (!isValidPaise(Number(discountPaise))) throw billingError('Discount must be a non-negative amount');
    discount = Number(discountPaise);
  } else if (discountPercent != null && discountPercent !== '') {
    const pct = Number(discountPercent);
    if (!Number.isFinite(pct) || pct < 0 || pct > 100) throw billingError('Discount percent must be 0-100');
    discount = Math.round((subtotalPaise * pct) / 100);
  }
  if (discount > subtotalPaise) throw billingError('Discount cannot exceed the bill subtotal');
  const tax = Number(taxPercent) || 0;
  if (tax < 0 || tax > 100) throw billingError('Tax percent must be 0-100');
  const taxablePaise = subtotalPaise - discount;
  const taxAmountPaise = Math.round((taxablePaise * tax) / 100);
  return {
    subtotalPaise,
    discountPaise: discount,
    taxPercent: tax,
    taxAmountPaise,
    totalPaise: taxablePaise + taxAmountPaise,
  };
}

/**
 * Validate + snapshot bill items. Service items resolve name/price from the
 * business catalogue (legacy rupee price -> paise); product items from the
 * Product collection (salePricePaise). An explicit unitPricePaise in the
 * payload is an owner price override. Phase 6: stock decrements when the
 * bill is created (syncBillStock); insufficient stock rejects the bill.
 */
async function resolveItems(rawItems, business, { ProductModel = Product } = {}) {
  if (!Array.isArray(rawItems) || rawItems.length === 0) {
    throw billingError('A bill needs at least one item');
  }
  if (rawItems.length > 50) throw billingError('Too many items on one bill');
  const items = [];
  const requestedStock = new Map();
  for (const raw of rawItems) {
    const kind = raw.kind === 'product' ? 'product' : 'service';
    const qty = raw.qty == null ? 1 : Number(raw.qty);
    if (!Number.isInteger(qty) || qty < 1 || qty > 999) throw billingError('Item quantity must be a whole number 1-999');
    let name = String(raw.name || '').trim();
    let unitPricePaise = raw.unitPricePaise != null && raw.unitPricePaise !== ''
      ? Number(raw.unitPricePaise)
      : (raw.unitPrice != null && raw.unitPrice !== '' ? rupeesToPaise(raw.unitPrice) : null);
    let refId = raw.refId || null;

    if (kind === 'service' && refId) {
      const svc = (business.services || []).find((s) => String(s._id) === String(refId));
      if (!svc) throw billingError('Service not found for this business');
      name = name || svc.name;
      if (unitPricePaise == null) unitPricePaise = rupeesToPaise(svc.price);
    } else if (kind === 'product' && refId) {
      const product = await ProductModel.findOne({ _id: refId, business: business._id });
      if (!product) throw billingError('Product not found for this business');
      if (product.isActive === false) throw billingError(`${product.name} is inactive and cannot be sold`);
      const wanted = (requestedStock.get(String(refId)) || 0) + qty;
      requestedStock.set(String(refId), wanted);
      if (Number(product.stockQty || 0) < wanted) {
        throw billingError(`Not enough stock for ${product.name}: ${product.stockQty || 0} available`);
      }
      name = name || product.name;
      if (unitPricePaise == null) unitPricePaise = product.salePricePaise || 0;
    }
    if (!name) throw billingError('Every bill item needs a name');
    if (unitPricePaise == null || !isValidPaise(unitPricePaise)) {
      throw billingError(`Price for "${name}" must be a non-negative amount`);
    }
    items.push({
      kind,
      refId: refId || null,
      name: name.slice(0, 120),
      qty,
      unitPricePaise,
      amountPaise: qty * unitPricePaise,
      barberId: raw.barberId || null,
      barberName: String(raw.barberName || '').slice(0, 80),
    });
  }
  return items;
}

/**
 * Atomic invoice sequence per business (Phase 0 Counter pattern, key
 * 'invoice'). Seeded from existing bill count on first use so a salon that
 * already has bills never reissues a number. Gaps are fine; duplicates are
 * prevented by the atomic $inc plus the unique {business, invoiceNo} index.
 */
async function nextInvoiceNo(business, { CounterModel = Counter, BillModel = Bill } = {}) {
  const prefix = business.settings?.invoicePrefix || 'INV-';
  const key = 'invoice';
  const existing = await CounterModel.findOne({ business: business._id, key });
  if (!existing) {
    const seed = typeof BillModel.countDocuments === 'function'
      ? await BillModel.countDocuments({ business: business._id })
      : 0;
    try {
      await CounterModel.create({ business: business._id, key, seq: seed });
    } catch (err) {
      if (err.code !== 11000) throw err; // concurrent first bill seeded it
    }
  }
  const counter = await CounterModel.findOneAndUpdate(
    { business: business._id, key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return `${prefix}${String(counter.seq).padStart(4, '0')}`;
}

/** Recompute cached money fields + status from items and Payment records. */
function recomputeBill(bill, payments = []) {
  const totals = computeTotals(bill.items || [], {
    discountPaise: bill.discountPaise || 0,
    taxPercent: bill.taxPercent || 0,
  });
  let advanceAdjustedPaise = 0;
  let amountPaidPaise = 0;
  for (const p of payments) {
    if (p.kind === 'advance' && p.status === 'verified') advanceAdjustedPaise += p.amountPaise || 0;
    if (p.kind === 'bill' && p.status === 'verified') amountPaidPaise += p.amountPaise || 0;
    if (p.kind === 'refund' && p.status === 'refunded') amountPaidPaise -= p.amountPaise || 0;
  }
  // An advance larger than the bill adjusts only up to the total; the excess
  // stays visible on the Payment record for a manual refund.
  advanceAdjustedPaise = Math.min(advanceAdjustedPaise, totals.totalPaise);
  const balanceDuePaise = Math.max(0, totals.totalPaise - advanceAdjustedPaise - amountPaidPaise);
  let status = 'draft';
  if (bill.status === 'void') status = 'void';
  else if (balanceDuePaise === 0) status = 'paid';
  else if (advanceAdjustedPaise + amountPaidPaise > 0) status = 'partial';
  Object.assign(bill, totals, { advanceAdjustedPaise, amountPaidPaise, balanceDuePaise, status });
  return bill;
}

async function paymentsForBill(billId, { PaymentModel = Payment } = {}) {
  const query = PaymentModel.find({ bill: billId });
  const rows = typeof query?.sort === 'function' ? await query.sort({ createdAt: 1 }) : await query;
  return rows || [];
}

/**
 * Create a bill. Claims an invoice number atomically, retries on the unique
 * index, links any verified-but-unadjusted advance for the appointment, then
 * records any initial split payments. Caller validates permissions.
 */
async function createBill({
  business, user, items, discountPaise, discountPercent, taxPercent,
  customer = {}, queue = null, appointment = null,
  barberId = null, barberName = '', notes = '', initialPayments = [],
}, deps = {}) {
  const BillModel = deps.BillModel || Bill;
  const PaymentModel = deps.PaymentModel || Payment;
  const resolvedItems = await resolveItems(items, business, deps);
  const tax = taxPercent != null && taxPercent !== ''
    ? Number(taxPercent)
    : Number(business.settings?.taxPercent) || 0;
  const totals = computeTotals(resolvedItems, { discountPaise, discountPercent, taxPercent: tax });

  // Validate initial payments up front so we never create a bill we then
  // cannot pay as requested (overpayment rejected before any write).
  const planned = (initialPayments || []).filter((p) => Number(p.amountPaise ?? (p.amount != null ? rupeesToPaise(p.amount) : 0)) > 0);
  let plannedTotal = 0;
  for (const p of planned) {
    const amountPaise = p.amountPaise != null ? Number(p.amountPaise) : rupeesToPaise(p.amount);
    if (!isValidPaise(amountPaise) || amountPaise === 0) throw billingError('Payment amount must be greater than zero');
    if (!PAYMENT_METHODS.includes(p.method)) throw billingError('Payment method must be cash, upi, card or other');
    plannedTotal += amountPaise;
  }

  // Verified advance waiting to adjust (appointment flow). Unverified /
  // pending advances never reduce the balance.
  let advances = [];
  if (appointment) {
    const q = PaymentModel.find({ business: business._id, appointment, kind: 'advance', status: 'verified', bill: null });
    advances = (typeof q?.sort === 'function' ? await q.sort({ createdAt: 1 }) : await q) || [];
  }
  const advanceTotal = advances.reduce((s, p) => s + (p.amountPaise || 0), 0);
  if (plannedTotal + Math.min(advanceTotal, totals.totalPaise) > totals.totalPaise) {
    throw billingError('Payments exceed the bill total');
  }

  let bill = null;
  let lastError;
  for (let attempt = 0; attempt < 5 && !bill; attempt += 1) {
    const invoiceNo = await nextInvoiceNo(business, deps);
    try {
      bill = await BillModel.create({
        business: business._id,
        invoiceNo,
        customer: {
          user: customer.user || null,
          profile: customer.profile || null,
          name: String(customer.name || '').slice(0, 120),
          phone: normalizePhone(customer.phone) || String(customer.phone || '').slice(0, 20),
        },
        items: resolvedItems,
        ...totals,
        advanceAdjustedPaise: 0,
        amountPaidPaise: 0,
        balanceDuePaise: totals.totalPaise,
        status: 'draft',
        queue: queue || null,
        appointment: appointment || null,
        barberId: barberId || null,
        barberName: barberName || '',
        createdBy: user?._id || null,
        notes: String(notes || '').slice(0, 500),
      });
    } catch (err) {
      if (err.code !== 11000) throw err;
      lastError = err; // invoice number raced; claim the next one
    }
  }
  if (!bill) throw lastError || billingError('Could not allocate an invoice number', 500);

  for (const advance of advances) {
    advance.bill = bill._id;
    advance.queue = advance.queue || queue || null;
    advance.customerProfile = advance.customerProfile || customer.profile || null;
    await advance.save();
  }
  for (const p of planned) {
    await PaymentModel.create({
      business: business._id,
      bill: bill._id,
      appointment: appointment || null,
      queue: queue || null,
      customerProfile: customer.profile || null,
      kind: 'bill',
      method: p.method,
      amountPaise: p.amountPaise != null ? Number(p.amountPaise) : rupeesToPaise(p.amount),
      reference: String(p.reference || '').slice(0, 120),
      status: 'verified',
      receivedBy: user?._id || null,
      verifiedBy: user?._id || null,
      verifiedAt: new Date(),
    });
  }
  const payments = await paymentsForBill(bill._id, deps);
  recomputeBill(bill, payments);
  await bill.save();
  // Phase 6: retail product items leave stock at billing (idempotent sync).
  await syncBillStockSafe({ bill, business, user, payments }, deps);
  return { bill, payments };
}

/** Record a (possibly split/partial) payment against a bill. */
async function recordBillPayment({ bill, business, user, amountPaise, amount, method, reference = '' }, deps = {}) {
  const PaymentModel = deps.PaymentModel || Payment;
  if (bill.status === 'void') throw billingError('Cannot take payment on a void bill');
  const amt = amountPaise != null ? Number(amountPaise) : rupeesToPaise(amount);
  if (!isValidPaise(amt) || amt === 0) throw billingError('Payment amount must be greater than zero');
  if (!PAYMENT_METHODS.includes(method)) throw billingError('Payment method must be cash, upi, card or other');
  const payments = await paymentsForBill(bill._id, deps);
  recomputeBill(bill, payments);
  if (amt > bill.balanceDuePaise) {
    throw billingError(`Payment exceeds the balance due (${fmtPaise(bill.balanceDuePaise)})`);
  }
  const payment = await PaymentModel.create({
    business: business._id,
    bill: bill._id,
    appointment: bill.appointment || null,
    queue: bill.queue || null,
    customerProfile: bill.customer?.profile || null,
    kind: 'bill',
    method,
    amountPaise: amt,
    reference: String(reference || '').slice(0, 120),
    status: 'verified',
    receivedBy: user?._id || null,
    verifiedBy: user?._id || null,
    verifiedAt: new Date(),
  });
  const all = await paymentsForBill(bill._id, deps);
  recomputeBill(bill, all);
  await bill.save();
  return { bill, payment, payments: all };
}

/**
 * Record a manual refund (cash/UPI handed back — no gateway). Cannot exceed
 * what was actually collected on the bill (bill payments + adjusted advance
 * minus earlier refunds).
 */
async function recordRefund({ bill, business, user, amountPaise, amount, method, reason = '' }, deps = {}) {
  const PaymentModel = deps.PaymentModel || Payment;
  if (bill.status === 'void') throw billingError('Cannot refund a void bill');
  const amt = amountPaise != null ? Number(amountPaise) : rupeesToPaise(amount);
  if (!isValidPaise(amt) || amt === 0) throw billingError('Refund amount must be greater than zero');
  if (!PAYMENT_METHODS.includes(method)) throw billingError('Refund method must be cash, upi, card or other');
  const payments = await paymentsForBill(bill._id, deps);
  recomputeBill(bill, payments);
  const collectedPaise = bill.advanceAdjustedPaise + bill.amountPaidPaise;
  if (amt > collectedPaise) {
    throw billingError(`Refund exceeds the amount collected (${fmtPaise(collectedPaise)})`);
  }
  const payment = await PaymentModel.create({
    business: business._id,
    bill: bill._id,
    appointment: bill.appointment || null,
    queue: bill.queue || null,
    customerProfile: bill.customer?.profile || null,
    kind: 'refund',
    method,
    amountPaise: amt,
    status: 'refunded',
    receivedBy: user?._id || null,
    verifiedBy: user?._id || null,
    verifiedAt: new Date(),
    notes: String(reason || '').slice(0, 500),
  });
  const all = await paymentsForBill(bill._id, deps);
  recomputeBill(bill, all);
  await bill.save();
  return { bill, payment, payments: all };
}

/** Pure day-end aggregation over one day's Payment + Bill records. */
function dayEndSummary(payments = [], bills = []) {
  const byMethod = {};
  for (const m of PAYMENT_METHODS) {
    byMethod[m] = { billPaymentsPaise: 0, advancesPaise: 0, refundsPaise: 0, netPaise: 0 };
  }
  let billPaymentsPaise = 0;
  let advancesReceivedPaise = 0;
  let refundsPaise = 0;
  let pendingAdvancesPaise = 0;
  for (const p of payments) {
    const bucket = byMethod[p.method] || byMethod.other;
    if (p.kind === 'bill' && p.status === 'verified') {
      bucket.billPaymentsPaise += p.amountPaise || 0;
      billPaymentsPaise += p.amountPaise || 0;
    } else if (p.kind === 'advance' && p.status === 'verified') {
      bucket.advancesPaise += p.amountPaise || 0;
      advancesReceivedPaise += p.amountPaise || 0;
    } else if (p.kind === 'advance' && p.status === 'pending') {
      pendingAdvancesPaise += p.amountPaise || 0;
    } else if (p.kind === 'refund' && p.status === 'refunded') {
      bucket.refundsPaise += p.amountPaise || 0;
      refundsPaise += p.amountPaise || 0;
    }
  }
  for (const m of PAYMENT_METHODS) {
    const b = byMethod[m];
    b.netPaise = b.billPaymentsPaise + b.advancesPaise - b.refundsPaise;
  }
  const liveBills = bills.filter((b) => b.status !== 'void');
  return {
    byMethod,
    billPaymentsPaise,
    advancesReceivedPaise,
    refundsPaise,
    pendingAdvancesPaise,
    // Sales = money collected against bills today, refunds excluded.
    salesCollectedPaise: billPaymentsPaise - refundsPaise,
    totalCollectedPaise: billPaymentsPaise + advancesReceivedPaise - refundsPaise,
    expectedCashPaise: byMethod.cash.netPaise,
    billsCount: liveBills.length,
    billsTotalPaise: liveBills.reduce((s, b) => s + (b.totalPaise || 0), 0),
    duesPaise: liveBills.reduce((s, b) => s + (b.balanceDuePaise || 0), 0),
  };
}

function whatsappBillLink(bill, business) {
  const phone = normalizePhone(bill.customer?.phone);
  if (!phone) return null;
  const lines = [
    `Hello${bill.customer?.name ? ` ${bill.customer.name}` : ''}! Your bill at ${business?.name || 'the salon'}:`,
    `Invoice ${bill.invoiceNo} — Total ${fmtPaise(bill.totalPaise)}`,
    bill.advanceAdjustedPaise ? `Advance adjusted: ${fmtPaise(bill.advanceAdjustedPaise)}` : '',
    bill.amountPaidPaise ? `Paid: ${fmtPaise(bill.amountPaidPaise)}` : '',
    bill.balanceDuePaise ? `Balance due: ${fmtPaise(bill.balanceDuePaise)}` : 'Fully paid. Thank you!',
  ].filter(Boolean);
  return `https://wa.me/91${phone}?text=${encodeURIComponent(lines.join('\n'))}`;
}

function billView(bill, business, payments) {
  const plain = bill && typeof bill.toObject === 'function' ? bill.toObject() : { ...bill };
  return {
    ...plain,
    businessName: business?.name || '',
    whatsappLink: whatsappBillLink(plain, business),
    ...(payments ? { payments: payments.map((p) => (typeof p.toObject === 'function' ? p.toObject() : p)) } : {}),
  };
}

module.exports = {
  PAYMENT_METHODS,
  billingError,
  fmtPaise,
  computeTotals,
  resolveItems,
  nextInvoiceNo,
  recomputeBill,
  paymentsForBill,
  createBill,
  recordBillPayment,
  recordRefund,
  dayEndSummary,
  whatsappBillLink,
  billView,
};
