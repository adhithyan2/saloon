/**
 * Phase 4 acceptance tests: billing, split/partial payments, advance
 * adjustment, refunds, dues, day-end reconciliation, barber scope.
 * No live MongoDB: in-memory fakes preserve the semantics under test
 * (atomic Counter $inc, unique invoice index via duplicate-key errors).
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
  notifyUser: async () => ({ ok: true }),
  createInAppNotification: async () => null,
});
stubModule('socket/queueHandler.js', {
  emitToBusiness: () => {}, emitToUser: () => {},
  broadcastQueueRefresh: async () => {},
  redactedPublicState: (s) => ({ businessId: s.businessId }),
});

const Bill = require('../models/Bill');
const Payment = require('../models/Payment');
const Counter = require('../models/Counter');
const Product = require('../models/Product');
const Queue = require('../models/Queue');
const Appointment = require('../models/Appointment');
const CustomerProfile = require('../models/CustomerProfile');
const billing = require('../services/billingService');
const billingController = require('../controllers/billingController');

function fakeRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}
function matches(row, filter = {}) {
  return Object.entries(filter).every(([key, cond]) => {
    const val = key.split('.').reduce((o, k) => o?.[k], row);
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('$gt' in cond && !(val > cond.$gt)) return false;
      if ('$gte' in cond && !(new Date(val) >= new Date(cond.$gte))) return false;
      if ('$lte' in cond && !(new Date(val) <= new Date(cond.$lte))) return false;
      if ('$in' in cond && !cond.$in.map(String).includes(String(val))) return false;
      if ('$nin' in cond && cond.$nin.map(String).includes(String(val ?? ''))) return false;
      return true;
    }
    if (cond === null) return val == null;
    return String(val ?? '') === String(cond ?? '');
  });
}
function chain(rows) {
  const q = {
    sort: (spec) => {
      const [key, dir] = Object.entries(spec)[0];
      rows.sort((a, b) => (new Date(a[key]) - new Date(b[key])) * dir);
      return q;
    },
    limit: (n) => { rows = rows.slice(0, n); return q; },
    then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject),
  };
  return q;
}

/** Fresh in-memory stores patched onto the real model statics. */
function freshStores() {
  const stores = { bills: [], payments: [], counters: [], products: [] };
  let seq = 0;
  const makeDoc = (doc) => ({
    ...doc,
    _id: doc._id || `id${++seq}`,
    createdAt: doc.createdAt || new Date(),
    save: async function save() { return this; },
  });
  Bill.create = async (doc) => {
    if (stores.bills.some((b) => String(b.business) === String(doc.business) && b.invoiceNo === doc.invoiceNo)) {
      const err = new Error('duplicate invoice'); err.code = 11000; throw err;
    }
    const row = makeDoc(doc); stores.bills.push(row); return row;
  };
  Bill.findById = async (id) => stores.bills.find((b) => String(b._id) === String(id)) || null;
  Bill.findOne = async (filter) => stores.bills.find((b) => matches(b, filter)) || null;
  Bill.find = (filter) => chain(stores.bills.filter((b) => matches(b, filter)));
  Bill.countDocuments = async (filter) => stores.bills.filter((b) => matches(b, filter)).length;

  Payment.create = async (doc) => { const row = makeDoc(doc); stores.payments.push(row); return row; };
  Payment.find = (filter) => chain(stores.payments.filter((p) => matches(p, filter)));
  Payment.findOne = async (filter) => stores.payments.find((p) => matches(p, filter)) || null;

  Counter.findOne = async (filter) => stores.counters.find((c) => matches(c, filter)) || null;
  Counter.create = async (doc) => {
    if (stores.counters.some((c) => matches(c, { business: doc.business, key: doc.key }))) {
      const err = new Error('duplicate counter'); err.code = 11000; throw err;
    }
    const row = makeDoc(doc); stores.counters.push(row); return row;
  };
  // Atomic in the fake, as findOneAndUpdate($inc) is in MongoDB.
  Counter.findOneAndUpdate = async (filter, update) => {
    let row = stores.counters.find((c) => matches(c, filter));
    if (!row) { row = makeDoc({ ...filter, seq: 0 }); stores.counters.push(row); }
    row.seq += update.$inc.seq;
    return { ...row }; // Mongo returns a snapshot, not a live reference
  };
  Product.findOne = async (filter) => stores.products.find((p) => matches(p, filter)) || null;
  return stores;
}

const salon = (overrides = {}) => ({
  _id: 'biz1', name: 'Test Salon', owner: 'owner1',
  services: [
    { _id: 'svc-haircut', name: 'Haircut', price: 150, duration: 30 },
    { _id: 'svc-shave', name: 'Shave', price: 100, duration: 20 },
  ],
  staff: [
    { _id: 'staff-arun', name: 'Arun', isActive: true, services: ['svc-haircut'] },
    { _id: 'staff-bala', name: 'Bala', isActive: true, services: ['svc-haircut', 'svc-shave'] },
  ],
  settings: { taxPercent: 0, invoicePrefix: 'INV-', tokenPrefix: 'T-' },
  payments: { requirePayment: true, advanceAmount: 50, paymentMode: 'both' },
  save: async function save() { return this; },
  ...overrides,
});
const owner = { _id: 'owner1', role: 'business' };
const haircut = [{ kind: 'service', refId: 'svc-haircut', name: 'Haircut', qty: 1 }];

test('totals: paise-exact tax + discount (amount and percent)', () => {
  const items = [{ amountPaise: 15000 }, { amountPaise: 10000 }];
  assert.deepEqual(
    billing.computeTotals(items, { discountPaise: 5000, taxPercent: 18 }),
    { subtotalPaise: 25000, discountPaise: 5000, taxPercent: 18, taxAmountPaise: 3600, totalPaise: 23600 }
  );
  const pct = billing.computeTotals(items, { discountPercent: 10, taxPercent: 5 });
  assert.equal(pct.discountPaise, 2500);
  assert.equal(pct.taxAmountPaise, 1125);
  assert.equal(pct.totalPaise, 23625);
  assert.throws(() => billing.computeTotals(items, { discountPaise: 99999 }), /exceed/);
});

test('complete a haircut -> bill -> cash payment -> sequential invoice, totals correct', async () => {
  freshStores();
  const business = salon({ settings: { taxPercent: 18, invoicePrefix: 'INV-' } });
  const first = await billing.createBill({
    business, user: owner, items: haircut, discountPaise: 5000,
    customer: { name: 'Ravi', phone: '9876543210' },
    initialPayments: [{ method: 'cash', amountPaise: 11800 }],
  });
  // 15000 - 5000 = 10000 taxable, +18% = 11800, fully paid in cash.
  assert.equal(first.bill.invoiceNo, 'INV-0001');
  assert.equal(first.bill.totalPaise, 11800);
  assert.equal(first.bill.status, 'paid');
  assert.equal(first.bill.balanceDuePaise, 0);
  assert.ok(billing.whatsappBillLink(first.bill, business).includes('wa.me/919876543210'));

  const second = await billing.createBill({ business, user: owner, items: haircut });
  assert.equal(second.bill.invoiceNo, 'INV-0002');
  assert.equal(second.bill.status, 'draft'); // no payment state missing: draft + full balance
  assert.equal(second.bill.balanceDuePaise, second.bill.totalPaise);
  assert.equal(billing.whatsappBillLink(second.bill, business), null); // no phone
});

test('concurrent bill creation never duplicates invoice numbers', async () => {
  freshStores();
  const business = salon();
  const results = await Promise.all(
    Array.from({ length: 20 }, () => billing.createBill({ business, user: owner, items: haircut }))
  );
  const numbers = results.map((r) => r.bill.invoiceNo);
  assert.equal(new Set(numbers).size, 20);
  assert.ok(numbers.includes('INV-0001') && numbers.includes('INV-0020'));
});

test('split payment, partial balance, overpayment rejected', async () => {
  freshStores();
  const business = salon();
  const { bill } = await billing.createBill({
    business, user: owner,
    items: [...haircut, { kind: 'service', refId: 'svc-shave', name: 'Shave', qty: 1 }],
    initialPayments: [
      { method: 'cash', amountPaise: 10000 },
      { method: 'upi', amountPaise: 5000, reference: 'txn1' },
    ],
  });
  assert.equal(bill.totalPaise, 25000);
  assert.equal(bill.status, 'partial');
  assert.equal(bill.balanceDuePaise, 10000);

  await assert.rejects(
    billing.recordBillPayment({ bill, business, user: owner, amountPaise: 10001, method: 'cash' }),
    /exceeds the balance/
  );
  const done = await billing.recordBillPayment({ bill, business, user: owner, amount: 100, method: 'card' });
  assert.equal(done.bill.status, 'paid');
  assert.equal(done.bill.amountPaidPaise, 25000);
  assert.equal(done.payments.length, 3);
});

test('advance: pending does not adjust, verified adjusts, rejected does not', async () => {
  const stores = freshStores();
  const business = salon();
  const mkAdvance = (status, appointment) => Payment.create({
    business: 'biz1', appointment, kind: 'advance', method: 'upi',
    amountPaise: 5000, reference: 'txn-adv', status,
  });

  await mkAdvance('pending', 'appt-pending');
  const pendingBill = await billing.createBill({
    business, user: owner, items: haircut, appointment: 'appt-pending',
  });
  assert.equal(pendingBill.bill.advanceAdjustedPaise, 0);
  assert.equal(pendingBill.bill.balanceDuePaise, 15000);

  await mkAdvance('verified', 'appt-verified');
  const verifiedBill = await billing.createBill({
    business, user: owner, items: haircut, appointment: 'appt-verified',
    initialPayments: [{ method: 'cash', amountPaise: 10000 }],
  });
  assert.equal(verifiedBill.bill.advanceAdjustedPaise, 5000);
  assert.equal(verifiedBill.bill.status, 'paid');
  // Advance ledger record now linked to the bill (cannot adjust twice).
  const linked = stores.payments.find((p) => p.appointment === 'appt-verified');
  assert.equal(String(linked.bill), String(verifiedBill.bill._id));

  await mkAdvance('failed', 'appt-failed');
  const failedBill = await billing.createBill({
    business, user: owner, items: haircut, appointment: 'appt-failed',
  });
  assert.equal(failedBill.bill.advanceAdjustedPaise, 0);
  assert.equal(failedBill.bill.balanceDuePaise, 15000);
});

test('refund recorded, capped at collected, excluded from day-end sales', async () => {
  const stores = freshStores();
  const business = salon();
  const { bill } = await billing.createBill({
    business, user: owner, items: haircut,
    initialPayments: [{ method: 'cash', amountPaise: 15000 }],
  });
  await assert.rejects(
    billing.recordRefund({ bill, business, user: owner, amountPaise: 15001, method: 'cash' }),
    /exceeds the amount collected/
  );
  const refunded = await billing.recordRefund({
    bill, business, user: owner, amountPaise: 5000, method: 'cash', reason: 'customer unhappy',
  });
  assert.equal(refunded.bill.amountPaidPaise, 10000);
  assert.equal(refunded.bill.balanceDuePaise, 5000);
  assert.equal(refunded.bill.status, 'partial');

  const summary = billing.dayEndSummary(stores.payments, stores.bills);
  assert.equal(summary.billPaymentsPaise, 15000);
  assert.equal(summary.refundsPaise, 5000);
  assert.equal(summary.salesCollectedPaise, 10000); // refund excluded from sales
  assert.equal(summary.expectedCashPaise, 10000);
});

test('day-end reconciles with seeded payments; dues list open balances', async () => {
  const stores = freshStores();
  const business = salon();
  await billing.createBill({
    business, user: owner, items: haircut,
    initialPayments: [{ method: 'upi', amountPaise: 15000 }],
  });
  const due = await billing.createBill({
    business, user: owner, items: haircut, customer: { name: 'Due Customer', phone: '9000000001' },
    initialPayments: [{ method: 'cash', amountPaise: 5000 }],
  });
  await Payment.create({
    business: 'biz1', kind: 'advance', method: 'upi', amountPaise: 5000, status: 'verified',
  });
  await Payment.create({
    business: 'biz1', kind: 'advance', method: 'upi', amountPaise: 7000, status: 'pending',
  });

  const summary = billing.dayEndSummary(stores.payments, stores.bills);
  assert.equal(summary.billsCount, 2);
  assert.equal(summary.byMethod.upi.billPaymentsPaise, 15000);
  assert.equal(summary.byMethod.cash.billPaymentsPaise, 5000);
  assert.equal(summary.advancesReceivedPaise, 5000);
  assert.equal(summary.pendingAdvancesPaise, 7000);
  assert.equal(summary.expectedCashPaise, 5000);
  assert.equal(summary.totalCollectedPaise, 25000);
  assert.equal(summary.duesPaise, 10000);
  assert.equal(due.bill.balanceDuePaise, 10000);
});

test('standalone product item bills at sale price and decrements stock (Phase 6)', async () => {
  const stores = freshStores();
  stores.products.push({
    _id: 'prod1', business: 'biz1', name: 'Hair Gel', salePricePaise: 29900, stockQty: 10,
    save: async function save() { return this; },
  });
  const business = salon();
  const { bill } = await billing.createBill({
    business, user: owner,
    items: [{ kind: 'product', refId: 'prod1', qty: 2 }],
    initialPayments: [{ method: 'cash', amountPaise: 59800 }],
  });
  assert.equal(bill.items[0].name, 'Hair Gel');
  assert.equal(bill.totalPaise, 59800);
  assert.equal(bill.status, 'paid');
  assert.equal(stores.products[0].stockQty, 8); // Phase 6: sale decrements stock
});

test('controller: queue complete+bill once, duplicate 409, barber scope, cross-business 403', async () => {
  freshStores();
  const business = salon();
  CustomerProfile.findById = async () => null; // Phase 5 recompute no-ops
  Queue.findById = async () => null;
  Appointment.findById = async () => null;
  const queueDoc = {
    _id: 'q1', business: 'biz1', status: 'in_service', tokenNumber: 1,
    walkInName: 'Ravi', phone: '9876543210', serviceId: 'svc-haircut',
    serviceName: 'Haircut', priceSnapshotPaise: 15000,
    staffId: 'staff-arun', staffName: 'Arun', customerProfile: 'p1',
    startedAt: new Date(Date.now() - 20 * 60000), bill: null,
    save: async function save() { return this; },
  };
  const barberReq = (body = {}) => ({
    user: { _id: 'barber1', role: 'staff', staffId: 'staff-arun', business: 'biz1' },
    business, queueEntry: queueDoc, staffMember: business.staff[0],
    params: { id: 'q1' }, body, query: {},
  });

  let res = fakeRes();
  await billingController.createBillFromQueue(
    barberReq({ payments: [{ method: 'cash', amountPaise: 15000 }] }), res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.bill.invoiceNo, 'INV-0001');
  assert.equal(res.body.bill.status, 'paid');
  assert.equal(queueDoc.status, 'completed');
  assert.equal(String(queueDoc.bill), String(res.body.bill._id));
  const billId = res.body.bill._id;

  // Second bill for same queue entry prevented.
  res = fakeRes();
  await billingController.createBillFromQueue(barberReq({}), res, (e) => { throw e; });
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.bill.invoiceNo, 'INV-0001');

  // Another barber cannot view/pay this bill; owner can.
  const otherBarber = {
    user: { _id: 'barber2', role: 'staff', staffId: 'staff-bala', business: 'biz1' },
    business, staffMember: business.staff[1], params: { id: billId }, body: {}, query: {},
  };
  res = fakeRes();
  await billingController.getBill(otherBarber, res, (e) => { throw e; });
  assert.equal(res.statusCode, 403);

  // Cross-business owner blocked.
  const foreign = {
    user: { _id: 'owner2', role: 'business' },
    business: salon({ _id: 'biz2' }), params: { id: billId }, body: {}, query: {},
  };
  res = fakeRes();
  await billingController.getBill(foreign, res, (e) => { throw e; });
  assert.equal(res.statusCode, 403);
  res = fakeRes();
  await billingController.recordPayment(
    { ...foreign, body: { method: 'cash', amountPaise: 100 } }, res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 403);
});

test('controller: edit before payment ok, after payment blocked; void rules', async () => {
  freshStores();
  const business = salon();
  const req = (id, body = {}) => ({
    user: owner, business, params: { id }, body, query: {},
  });
  let res = fakeRes();
  await billingController.createStandaloneBill(
    { user: owner, business, params: {}, query: {}, body: { items: haircut, customer: { name: 'A', phone: '9876543210' } } },
    res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 201);
  const billId = res.body.bill._id;
  assert.equal(res.body.bill.customer.phone, '9876543210');

  res = fakeRes();
  await billingController.updateBill(req(billId, { discountPaise: 5000 }), res, (e) => { throw e; });
  assert.equal(res.body.bill.totalPaise, 10000);

  res = fakeRes();
  await billingController.recordPayment(req(billId, { method: 'upi', amountPaise: 4000 }), res, (e) => { throw e; });
  assert.equal(res.body.bill.status, 'partial');

  res = fakeRes();
  await billingController.updateBill(req(billId, { discountPaise: 0 }), res, (e) => { throw e; });
  assert.equal(res.statusCode, 400); // payments exist

  res = fakeRes();
  await billingController.voidBill(req(billId), res, (e) => { throw e; });
  assert.equal(res.statusCode, 400); // money collected, refund first

  res = fakeRes();
  await billingController.recordBillRefund(
    req(billId, { method: 'upi', amountPaise: 4000, reason: 'cancelled' }), res, (e) => { throw e; }
  );
  assert.equal(res.body.bill.amountPaidPaise, 0);

  res = fakeRes();
  await billingController.voidBill(req(billId), res, (e) => { throw e; });
  assert.equal(res.body.bill.status, 'void');
  assert.equal(res.body.bill.balanceDuePaise, 0);
});
