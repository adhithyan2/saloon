/**
 * Phase 6 acceptance tests: sales reconciliation (method/barber/service),
 * monthly P&L + expenses, commission, CSV, stock ledger (purchase/sale/
 * consumption/void/refund restore-once, negative guard, low-stock crossing
 * dedupe), permission matrix. No live MongoDB: in-memory fakes.
 * Run: npm test
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function stubModule(relPath, exportsObj) {
  const abs = require.resolve(path.join(__dirname, '..', relPath));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exportsObj };
}
stubModule('services/notificationService.js', {
  notifyUser: async () => ({ ok: true }), createInAppNotification: async () => null,
});
stubModule('socket/queueHandler.js', {
  emitToBusiness: () => {}, emitToUser: () => {},
  broadcastQueueRefresh: async () => {},
  redactedPublicState: (s) => ({ businessId: s.businessId }),
});

const Bill = require('../models/Bill');
const Queue = require('../models/Queue');
const {
  parseRange, parseMonth, salesReport, monthlyPL, barberPerformance,
  salesCsv, expensesCsv, plCsv,
} = require('../services/reportService');
const { applyStockMovement, syncBillStock, isLowStock } = require('../services/inventoryService');
const reportsController = require('../controllers/reportsController');
const { requireOwner } = require('../middleware/auth');

const IST = (key, h = 12) => new Date(`${key}T${String(h).padStart(2, '0')}:00:00+05:30`);
const day = parseRange({ date: '2027-01-05' });

// Seeded day: haircut bill (advance adjusted + split), product bill partial,
// old bill dues collected, refund, pending advance, void bill excluded.
function seededDay() {
  const bills = [
    {
      _id: 'b1', status: 'paid', createdAt: IST('2027-01-05', 10),
      subtotalPaise: 25000, discountPaise: 0, taxAmountPaise: 0, totalPaise: 25000,
      advanceAdjustedPaise: 5000, amountPaidPaise: 18000, balanceDuePaise: 2000,
      barberId: 'barber1', barberName: 'Arun',
      items: [
        { kind: 'service', name: 'Haircut', qty: 1, amountPaise: 15000, barberId: 'barber1', barberName: 'Arun' },
        { kind: 'service', name: 'Beard Trim', qty: 1, amountPaise: 10000, barberId: 'barber2', barberName: 'Bala' },
      ],
    },
    {
      _id: 'b2', status: 'partial', createdAt: IST('2027-01-05', 11),
      subtotalPaise: 29900, discountPaise: 0, taxAmountPaise: 0, totalPaise: 29900,
      advanceAdjustedPaise: 0, amountPaidPaise: 10000, balanceDuePaise: 19900,
      items: [{ kind: 'product', name: 'Hair Gel', qty: 1, amountPaise: 29900 }],
    },
    {
      _id: 'b0', status: 'paid', createdAt: IST('2027-01-02', 10),
      subtotalPaise: 15000, discountPaise: 0, taxAmountPaise: 0, totalPaise: 15000,
      advanceAdjustedPaise: 0, amountPaidPaise: 15000, balanceDuePaise: 0,
      items: [{ kind: 'service', name: 'Haircut', qty: 1, amountPaise: 15000, barberId: 'barber1', barberName: 'Arun' }],
    },
    {
      _id: 'b3', status: 'void', createdAt: IST('2027-01-05', 12),
      subtotalPaise: 99900, discountPaise: 0, taxAmountPaise: 0, totalPaise: 99900,
      advanceAdjustedPaise: 0, amountPaidPaise: 0, balanceDuePaise: 0,
      items: [{ kind: 'service', name: 'Haircut', qty: 1, amountPaise: 99900 }],
    },
  ];
  const payments = [
    { kind: 'advance', status: 'verified', method: 'upi', amountPaise: 5000, bill: 'b1', createdAt: IST('2027-01-04', 10) },
    { kind: 'bill', status: 'verified', method: 'cash', amountPaise: 12000, bill: 'b1', createdAt: IST('2027-01-05', 10) },
    { kind: 'bill', status: 'verified', method: 'upi', amountPaise: 8000, bill: 'b1', createdAt: IST('2027-01-05', 10) },
    { kind: 'refund', status: 'refunded', method: 'cash', amountPaise: 2000, bill: 'b1', createdAt: IST('2027-01-05', 13) },
    { kind: 'bill', status: 'verified', method: 'card', amountPaise: 10000, bill: 'b2', createdAt: IST('2027-01-05', 11) },
    { kind: 'bill', status: 'verified', method: 'cash', amountPaise: 15000, bill: 'b0', createdAt: IST('2027-01-05', 9) },
    { kind: 'advance', status: 'verified', method: 'upi', amountPaise: 5000, bill: null, createdAt: IST('2027-01-05', 14) },
    { kind: 'advance', status: 'pending', method: 'upi', amountPaise: 7000, bill: null, createdAt: IST('2027-01-05', 15) },
  ];
  return { bills, payments };
}

test('sales: seeded day reconciles by method/barber/service paise-exact', () => {
  const { bills, payments } = seededDay();
  const r = salesReport({ payments, bills, start: day.start, end: day.end });
  // bill payments 12000+8000+10000+15000=45000, refund 2000
  assert.equal(r.billPaymentsPaise, 45000);
  assert.equal(r.salesCollectedPaise, 43000);
  assert.equal(r.advancesReceivedPaise, 5000); // yesterday's advance excluded
  assert.equal(r.pendingAdvancesPaise, 7000);
  assert.equal(r.duesCollectedPaise, 15000); // b0 created before the day
  assert.equal(r.billedPaise, 54900); // b1+b2, void excluded
  assert.equal(r.billsCount, 2);
  assert.equal(r.byMethod.cash.netPaise, 12000 + 15000 - 2000);
  assert.equal(r.byMethod.upi.netPaise, 8000 + 5000);
  assert.equal(r.byMethod.card.netPaise, 10000);
  const methodNet = Object.values(r.byMethod).reduce((s, b) => s + b.netPaise, 0);
  assert.equal(methodNet, r.totalCollectedPaise);
  // item attribution sums to subtotal of the day's live bills
  assert.equal(r.byService.reduce((s, x) => s + x.amountPaise, 0), r.subtotalPaise);
  assert.equal(r.byBarber.reduce((s, x) => s + x.amountPaise, 0), r.subtotalPaise);
  assert.equal(r.byService.find((s) => s.name === 'Haircut').amountPaise, 15000);
  assert.equal(r.byBarber.find((b) => b.barberName === 'Arun').amountPaise, 15000);
  assert.equal(r.byBarber.find((b) => b.barberName === 'Bala').amountPaise, 10000);
});

test('monthly P&L: expense entry changes profit exactly', () => {
  const { bills, payments } = seededDay();
  const month = parseMonth({ month: '2027-01' });
  const base = monthlyPL({ payments, bills, expenses: [], start: month.start, end: month.end });
  // January bill payments: 45000 (5th) ; advance verified in Jan: 5000+5000
  assert.equal(base.salesCollectedPaise, 43000);
  const withRent = monthlyPL({
    payments, bills,
    expenses: [
      { category: 'rent', amountPaise: 1500000, date: IST('2027-01-01') },
      { category: 'supplies', amountPaise: 25050, date: IST('2027-01-20') },
      { category: 'rent', amountPaise: 99900, date: IST('2026-12-31') }, // outside month
    ],
    start: month.start, end: month.end,
  });
  assert.equal(withRent.expensesPaise, 1525050);
  assert.equal(withRent.expensesByCategory.rent, 1500000);
  assert.equal(withRent.profitPaise, base.profitPaise - 1525050);
  assert.equal(withRent.cashProfitPaise, withRent.profitPaise + withRent.advancesReceivedPaise);
});

test('commission: collected fraction, per-barber override wins', () => {
  const business = {
    settings: { commissionPercent: 10 },
    staff: [
      { _id: 'barber1', name: 'Arun', commissionPercent: 20 },
      { _id: 'barber2', name: 'Bala', commissionPercent: null },
    ],
  };
  const { bills } = seededDay();
  const queueEntries = [
    { status: 'completed', staffId: 'barber1', staffName: 'Arun', completedAt: IST('2027-01-05', 10) },
    { status: 'completed', staffId: 'barber1', staffName: 'Arun', completedAt: IST('2027-01-05', 11) },
    { status: 'no_show', staffId: 'barber2', completedAt: IST('2027-01-05', 11) },
  ];
  const { barbers, totals } = barberPerformance({
    business, bills, queueEntries, start: day.start, end: day.end,
  });
  const arun = barbers.find((b) => b.barberName === 'Arun');
  const bala = barbers.find((b) => b.barberName === 'Bala');
  // b1 collected fraction = (5000+18000)/25000 = 0.92
  assert.equal(arun.servicesCompleted, 2);
  assert.equal(arun.revenuePaise, 15000);
  assert.equal(arun.collectedRevenuePaise, 13800);
  assert.equal(arun.commissionPercent, 20);
  assert.equal(arun.commissionPaise, 2760);
  assert.equal(bala.collectedRevenuePaise, 9200);
  assert.equal(bala.commissionPercent, 10);
  assert.equal(bala.commissionPaise, 920);
  assert.equal(totals.commissionPaise, 2760 + 920);
});

test('CSV: totals, rupee formatting, escaping', () => {
  const { bills, payments } = seededDay();
  const report = salesReport({ payments, bills, start: day.start, end: day.end });
  const csv = salesCsv(report, { from: '2027-01-05', to: '2027-01-05' });
  assert.match(csv, /Sales collected \(bill payments - refunds\) INR,430\.00/);
  assert.match(csv, /cash,270\.00,0\.00,20\.00,250\.00/);
  const exp = expensesCsv([
    { date: IST('2027-01-03'), category: 'supplies', amountPaise: 12345, note: 'gel, "premium"\nbatch' },
  ]);
  assert.match(exp, /"gel, ""premium""\nbatch"/);
  assert.match(exp, /Total,,123\.45,/);
  const pl = plCsv({
    salesCollectedPaise: 43000, advancesReceivedPaise: 10000, billedPaise: 54900,
    billsCount: 2, expensesByCategory: { rent: 1500000 }, expensesPaise: 1500000,
    profitPaise: -1457000, cashProfitPaise: -1447000,
  }, { month: '2027-01' });
  assert.match(pl, /Profit \(sales - expenses\) INR,-14570\.00/);
});

// --- inventory fakes --------------------------------------------------------
function inventoryFakes() {
  const products = [{
    _id: 'prod1', business: 'biz1', name: 'Hair Gel', unit: 'piece',
    stockQty: 0, reorderLevel: 3, isActive: true,
    save: async function save() { return this; },
  }];
  const movements = [];
  const ProductModel = {
    findOne: async (f) => products.find(
      (p) => String(p._id) === String(f._id) && String(p.business) === String(f.business)
    ) || null,
    findOneAndUpdate: async (f, update) => {
      const p = products.find(
        (x) => String(x._id) === String(f._id) && String(x.business) === String(f.business)
      );
      if (!p) return null;
      if (f.stockQty?.$gte != null && p.stockQty < f.stockQty.$gte) return null;
      p.stockQty += update.$inc.stockQty;
      return p;
    },
  };
  const StockMovementModel = {
    create: async (d) => {
      const row = { _id: `m${movements.length + 1}`, createdAt: new Date(), ...d };
      movements.push(row);
      return row;
    },
    find: (f) => movements.filter(
      (m) => String(m.business) === String(f.business) && String(m.refBill) === String(f.refBill)
    ),
  };
  const alerts = [];
  const deps = {
    ProductModel, StockMovementModel,
    notifyOwner: async ({ product }) => { alerts.push(product.name); },
  };
  const business = { _id: 'biz1', owner: 'owner1', name: 'Salon' };
  return { products, movements, deps, business, alerts };
}

test('stock: purchase/sale/consumption chain, negative guard, low-stock crossing once', async () => {
  const { products, movements, deps, business, alerts } = inventoryFakes();
  const move = (type, qtyDelta, extra = {}) => applyStockMovement(
    { business, productId: 'prod1', type, qtyDelta, ...extra }, deps
  );
  await move('purchase', 10);
  assert.equal(products[0].stockQty, 10);
  await move('sale', -2);
  await move('consumption', -1);
  assert.equal(products[0].stockQty, 7);
  assert.deepEqual(movements.map((m) => m.stockAfter), [10, 8, 7]);
  await assert.rejects(() => move('sale', -99), /Not enough stock/);
  assert.equal(products[0].stockQty, 7);
  // cross reorder level 3: 7 -> 3 alerts; further sales below do not re-alert
  const crossed = await move('sale', -4);
  assert.equal(crossed.lowStockAlert, true);
  const below = await move('sale', -1);
  assert.equal(below.lowStockAlert, false);
  assert.deepEqual(alerts, ['Hair Gel']);
  assert.equal(isLowStock(products[0]), true);
  // restock above, cross again -> second alert
  await move('purchase', 10);
  await move('consumption', -10);
  assert.equal(alerts.length, 2);
  // explicit override may go negative (owner adjustment)
  await move('adjustment', -5, { allowNegative: true });
  assert.equal(products[0].stockQty, -3);
});

test('bill stock: sale decrements, edit adjusts, void/full-refund restore once', async () => {
  const { products, movements, deps, business } = inventoryFakes();
  await applyStockMovement(
    { business, productId: 'prod1', type: 'purchase', qtyDelta: 10 }, deps
  );
  const bill = {
    _id: 'bill1', invoiceNo: 'INV-0001', status: 'paid',
    advanceAdjustedPaise: 0, amountPaidPaise: 59800,
    items: [{ kind: 'product', refId: 'prod1', name: 'Hair Gel', qty: 2, amountPaise: 59800 }],
  };
  await syncBillStock({ bill, business, payments: [] }, deps);
  assert.equal(products[0].stockQty, 8);
  await syncBillStock({ bill, business, payments: [] }, deps); // idempotent
  assert.equal(products[0].stockQty, 8);
  // edit before payment: qty 2 -> 3
  bill.items[0].qty = 3;
  await syncBillStock({ bill, business, payments: [] }, deps);
  assert.equal(products[0].stockQty, 7);
  // partial refund: product not returned, no restore
  const partial = [{ kind: 'refund', status: 'refunded', amountPaise: 10000 }];
  bill.amountPaidPaise = 49800;
  await syncBillStock({ bill, business, payments: partial }, deps);
  assert.equal(products[0].stockQty, 7);
  // full refund: restore all, exactly once
  const full = [{ kind: 'refund', status: 'refunded', amountPaise: 59800 }];
  bill.amountPaidPaise = 0;
  await syncBillStock({ bill, business, payments: full }, deps);
  assert.equal(products[0].stockQty, 10);
  await syncBillStock({ bill, business, payments: full }, deps);
  assert.equal(products[0].stockQty, 10);
  // void path on a second bill
  const bill2 = {
    _id: 'bill2', invoiceNo: 'INV-0002', status: 'draft',
    advanceAdjustedPaise: 0, amountPaidPaise: 0,
    items: [{ kind: 'product', refId: 'prod1', name: 'Hair Gel', qty: 4, amountPaise: 119600 }],
  };
  await syncBillStock({ bill: bill2, business, payments: [] }, deps);
  assert.equal(products[0].stockQty, 6);
  bill2.status = 'void';
  await syncBillStock({ bill: bill2, business, payments: [] }, deps);
  await syncBillStock({ bill: bill2, business, payments: [] }, deps);
  assert.equal(products[0].stockQty, 10);
  // ledger chain reconciles: sum of deltas = stockQty
  assert.equal(movements.reduce((s, m) => s + m.qtyDelta, 0), products[0].stockQty);
});

test('permissions: owner-only guard, owner barber-performance report covers all barbers', async () => {
  const fakeRes = () => ({
    statusCode: 200, body: null,
    status(c) { this.statusCode = c; return this; },
    json(p) { this.body = p; return this; },
  });
  let nextCalled = false;
  const staffRes = fakeRes();
  requireOwner({ user: { role: 'staff' } }, staffRes, () => { nextCalled = true; });
  assert.equal(staffRes.statusCode, 403);
  assert.equal(nextCalled, false);
  requireOwner({ user: { role: 'owner' } }, fakeRes(), () => { nextCalled = true; });
  assert.equal(nextCalled, true);

  const { bills } = seededDay();
  Bill.find = async () => bills;
  Queue.find = async () => [];
  const req = {
    query: { date: '2027-01-05' },
    user: { _id: 'owner1', role: 'owner' },
    business: {
      _id: 'biz1',
      settings: { commissionPercent: 10 },
      staff: [{ _id: 'barber1', name: 'Arun' }, { _id: 'barber2', name: 'Bala' }],
    },
  };
  const res = fakeRes();
  await reportsController.getBarberPerformance(req, res, (e) => { throw e; });
  assert.ok(res.body.barbers.length >= 1);
  assert.ok(res.body.barbers.some((b) => b.barberName === 'Arun'));
});

test('expense body validation + IST month boundaries', () => {
  const { parseExpenseBody } = reportsController.__test;
  assert.match(parseExpenseBody({ amount: 0 }).error, /greater than zero/);
  assert.match(parseExpenseBody({ amount: 100, category: 'bogus' }).error, /Category/);
  const ok = parseExpenseBody({ amount: 1500.5, category: 'rent', date: '2027-01-31', note: 'Jan rent' });
  assert.equal(ok.value.amountPaise, 150050);
  const month = parseMonth({ month: '2027-01' });
  assert.ok(ok.value.date >= month.start && ok.value.date <= month.end);
  const range = parseRange({ from: '2027-01-05', to: '2027-01-01' }); // swapped input normalised
  assert.equal(range.from, '2027-01-01');
  assert.equal(range.to, '2027-01-05');
});
