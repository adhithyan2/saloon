/**
 * Phase 0 acceptance tests. No live MongoDB is available in this
 * environment, so models/services are stubbed with in-memory fakes that
 * preserve the semantics under test (atomic $inc, unique token index,
 * ownership checks, payment persistence on the document).
 * Run: npm test
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

// --- stub side-effectful services before requiring controllers ---
function stubModule(relPath, exportsObj) {
  const abs = require.resolve(path.join(__dirname, '..', relPath));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exportsObj };
}
let notifyCount = 0;
stubModule('services/notificationService.js', {
  notifyUser: async () => { notifyCount += 1; return { ok: true }; },
  createInAppNotification: async () => null,
  formatDate: () => '2027-01-01',
  sendViaProvider: async () => ({ ok: true, provider: 'console', messageId: '' }),
  logMessage: async () => {},
});
stubModule('services/pushService.js', {
  sendUserPush: async () => {},
  getVapidPublicKey: () => 'test',
});
// Real socket module first (for redaction test), then stub for controllers.
const { redactedPublicState } = require('../socket/queueHandler');
stubModule('socket/queueHandler.js', {
  emitToBusiness: () => {},
  emitToUser: () => {},
  broadcastQueueRefresh: async () => {},
});
stubModule('services/crowdAnalyticsService.js', {
  getCrowdAnalytics: async () => ({ source: 'insufficient', hourly: [], daily: [], peakHour: null }),
  buildBestTimes: async () => ({ best: [] }),
  getExpectedQueue: async () => ({ expectedQueue: 0 }),
});

const { nextTokenNumber, createQueueEntry } = require('../services/tokenService');
const helpers = require('../utils/helpers');
const { rateLimit } = require('../middleware/rateLimit');
const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const Business = require('../models/Business');
const businessController = require('../controllers/businessController');
const paymentController = require('../controllers/paymentController');

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    set() { return this; },
  };
}

// Fake Counter with atomic increment semantics (single-threaded JS makes
// the read-modify-write inside findOneAndUpdate effectively atomic here,
// mirroring MongoDB's atomic $inc).
function fakeCounterModel() {
  const store = new Map();
  return {
    store,
    async findOne({ business, key }) {
      return store.get(`${business}:${key}`) || null;
    },
    async create(doc) {
      const k = `${doc.business}:${doc.key}`;
      if (store.has(k)) { const e = new Error('dup'); e.code = 11000; throw e; }
      store.set(k, { ...doc });
      return store.get(k);
    },
    async findOneAndUpdate({ business, key }, update, opts) {
      const k = `${business}:${key}`;
      if (!store.has(k)) {
        if (!opts?.upsert) return null;
        store.set(k, { business, key, seq: 0 });
      }
      const doc = store.get(k);
      doc.seq += update.$inc.seq;
      return { ...doc }; // snapshot, like a Mongoose document
    },
  };
}

function fakeQueueModel(existing = []) {
  const entries = [...existing];
  return {
    entries,
    findOne(query) {
      const matches = entries.filter((e) => String(e.business) === String(query.business));
      const sorted = matches.sort((a, b) => b.tokenNumber - a.tokenNumber);
      return {
        sort: () => ({ select: async () => sorted[0] || null }),
      };
    },
    async create(doc) {
      const dup = entries.some(
        (e) => String(e.business) === String(doc.business)
          && String(e.queueDate) === String(doc.queueDate)
          && e.tokenNumber === doc.tokenNumber
      );
      if (dup) { const e = new Error('duplicate token'); e.code = 11000; throw e; }
      const entry = { _id: `q${entries.length + 1}`, ...doc };
      entries.push(entry);
      return entry;
    },
  };
}

test('concurrent token issuance: 50 unique sequential tokens', async () => {
  const CounterModel = fakeCounterModel();
  const QueueModel = fakeQueueModel();
  const tokens = await Promise.all(
    Array.from({ length: 50 }, () => nextTokenNumber('biz1', { CounterModel, QueueModel }))
  );
  assert.equal(new Set(tokens).size, 50);
  assert.deepEqual([...tokens].sort((a, b) => a - b), Array.from({ length: 50 }, (_, i) => i + 1));
});

test('two bookings (no token) + walk-in never share a token; counter seeds from existing max', async () => {
  const { start } = helpers.getTodayRange();
  const QueueModel = fakeQueueModel([
    { _id: 'old', business: 'biz1', queueDate: start, tokenNumber: 7, status: 'waiting' },
  ]);
  const CounterModel = fakeCounterModel();
  const a = await createQueueEntry(
    { business: 'biz1', queueDate: start, status: 'waiting', walkInName: 'Walk-in' },
    { CounterModel, QueueModel }
  );
  const b = await createQueueEntry(
    { business: 'biz1', queueDate: start, status: 'waiting', user: 'cust1' },
    { CounterModel, QueueModel }
  );
  assert.equal(a.tokenNumber, 8);
  assert.equal(b.tokenNumber, 9);
});

test('appointment schema persists drifted fields; no scheduled status', () => {
  const paths = Appointment.schema.paths;
  for (const field of [
    'paymentStatus', 'paymentMethod', 'paymentTransactionId', 'paymentInitiatedAt',
    'paidAt', 'advanceAmount', 'amount', 'bookingType', 'staffId', 'staffName',
    'checkedInAt', 'expectedStartTime', 'expectedEndTime', 'arrivalWindowStart',
    'reminderSentAt', 'serviceId', 'priceSnapshot',
  ]) {
    assert.ok(paths[field], `missing schema path ${field}`);
  }
  const statusEnum = Appointment.schema.path('status').enumValues;
  assert.ok(!statusEnum.includes('scheduled'));
  const doc = new Appointment({
    user: '507f1f77bcf86cd799439011',
    business: '507f1f77bcf86cd799439012',
    service: 'Haircut',
    date: new Date(),
    timeSlot: '10:00',
    paymentStatus: 'pending',
    advanceAmount: 100,
    bookingType: 'advance',
    staffName: 'Arun',
  });
  assert.equal(doc.paymentStatus, 'pending');
  assert.equal(doc.advanceAmount, 100);
  assert.equal(doc.tokenNumber, null);
});

test('queue unique token index exists', () => {
  const indexes = Queue.schema.indexes();
  const unique = indexes.find(
    ([fields, opts]) => fields.business && fields.queueDate && fields.tokenNumber && opts.unique
  );
  assert.ok(unique, 'unique {business, queueDate, tokenNumber} index missing');
});

test('IST helpers are host-timezone independent', () => {
  // 2027-01-01T20:00:00Z is 2027-01-02 01:30 IST.
  const instant = new Date('2027-01-01T20:00:00Z');
  assert.equal(helpers.istDateKey(instant), '2027-01-02');
  assert.equal(helpers.nowMinutesIST(instant), 90);
  assert.equal(helpers.weekdayNameForDateKey('2027-01-01'), 'friday');
});

test('rate limiter blocks after max', () => {
  const limiter = rateLimit({ windowMs: 60000, max: 3 });
  const req = { ip: '1.2.3.4', baseUrl: '/api/auth', path: '/login' };
  let passed = 0;
  for (let i = 0; i < 3; i += 1) limiter(req, fakeRes(), () => { passed += 1; });
  assert.equal(passed, 3);
  const res = fakeRes();
  limiter(req, res, () => { passed += 1; });
  assert.equal(passed, 3);
  assert.equal(res.statusCode, 429);
});

test('public socket state is redacted', () => {
  const state = {
    businessId: 'b1', isOpen: true, activeStaff: 2, waiting: 3, beingServed: 1,
    currentToken: 5, computedAt: 'now',
    queue: [{ customerName: 'Secret Name', tokenNumber: 6 }],
  };
  const redacted = redactedPublicState(state);
  assert.equal(redacted.waiting, 3);
  assert.equal(redacted.queue, undefined);
  assert.ok(!JSON.stringify(redacted).includes('Secret Name'));
});

test('cross-business skip/complete returns 403', async () => {
  const ownBusiness = { _id: 'biz-own', name: 'Own Salon', avgServiceTime: 30 };
  Business.findOne = async () => ownBusiness;
  Queue.findById = () => ({
    populate: async () => ({
      _id: 'q1', business: 'biz-other', status: 'waiting', tokenNumber: 1, user: null,
    }),
  });
  for (const handler of [businessController.skipCustomer, businessController.completeAppointment]) {
    const res = fakeRes();
    await handler({ user: { _id: 'owner1' }, params: { id: 'q1' }, body: {} }, res, (e) => { throw e; });
    assert.equal(res.statusCode, 403);
  }
});

test('complete with paid flag persists on queue + appointment', async () => {
  const ownBusiness = { _id: 'biz-own', name: 'Own Salon', avgServiceTime: 30 };
  Business.findOne = async () => ownBusiness;
  const queueDoc = {
    _id: 'q1', business: 'biz-own', status: 'called', tokenNumber: 3,
    user: null, appointment: 'appt1',
    async save() { return this; },
  };
  Queue.findById = () => ({ populate: async () => queueDoc });
  Queue.find = () => ({ populate: () => ({ sort: () => ({ limit: async () => [] }) }) });
  const apptDoc = {
    _id: 'appt1', status: 'checked_in', paymentStatus: 'pending', amount: 0,
    async save() { return this; },
  };
  Appointment.findById = async () => apptDoc;

  const res = fakeRes();
  await businessController.completeAppointment(
    { user: { _id: 'owner1' }, params: { id: 'q1' }, body: { paid: true, amount: 150, method: 'cash' } },
    res,
    (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(queueDoc.status, 'completed');
  assert.equal(queueDoc.paymentStatus, 'paid');
  assert.ok(queueDoc.paidAt instanceof Date);
  assert.equal(apptDoc.paymentStatus, 'paid');
  assert.equal(apptDoc.amount, 150);
});

test('payment submit -> verify persists paid state', async () => {
  const business = {
    _id: 'biz-own', name: 'Own Salon', services: [{ name: 'Haircut', price: 200 }],
    payments: { requirePayment: true, advanceAmount: 100, advanceType: 'fixed', paymentMode: 'both' },
    avgServiceTime: 30, staff: [],
  };
  Business.findOne = async () => business;
  Business.findById = () => ({ select: async () => business });
  const future = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
  const apptDoc = {
    _id: 'appt1', user: 'cust1', business: 'biz-own', service: 'Haircut',
    date: future, timeSlot: '10:00', status: 'confirmed', bookingType: 'advance',
    paymentStatus: 'none', amount: 0, advanceAmount: 100,
    async save() { return this; },
  };
  Appointment.findById = async () => apptDoc;

  let res = fakeRes();
  await paymentController.payAppointment(
    { user: { _id: 'cust1' }, params: { id: 'appt1' }, body: { method: 'upi', transactionId: 'TXN123' } },
    res,
    (e) => { throw e; }
  );
  assert.equal(apptDoc.paymentStatus, 'pending');
  assert.equal(apptDoc.paymentTransactionId, 'TXN123');

  // Online-only business cannot be bypassed with pay-at-business.
  business.payments.paymentMode = 'online';
  apptDoc.paymentStatus = 'none';
  res = fakeRes();
  await paymentController.payAppointment(
    { user: { _id: 'cust1' }, params: { id: 'appt1' }, body: { method: 'pay_at_business' } },
    res,
    (e) => { throw e; }
  );
  assert.equal(res.statusCode, 400);
  business.payments.paymentMode = 'both';
  apptDoc.paymentStatus = 'pending';

  res = fakeRes();
  await paymentController.verifyAppointmentPayment(
    { user: { _id: 'owner1' }, params: { id: 'appt1' }, body: { status: 'paid' } },
    res,
    (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(apptDoc.paymentStatus, 'paid');
  assert.ok(apptDoc.paidAt instanceof Date);
  assert.equal(apptDoc.status, 'confirmed');
});

test('service + staff CRUD through controller API', async () => {
  const doc = new Business({
    owner: '507f1f77bcf86cd799439011',
    name: 'Salon', category: 'salon', services: [], staff: [],
  });
  doc.save = async () => doc;
  Business.findOne = async () => doc;
  const req = (body, params = {}) => ({ user: { _id: 'owner1' }, body, params });
  const next = (e) => { throw e; };

  let res = fakeRes();
  await businessController.addService(req({ name: 'Haircut', price: 150, duration: 30 }), res, next);
  assert.equal(res.statusCode, 201);
  assert.equal(doc.services.length, 1);
  const serviceId = String(doc.services[0]._id);

  res = fakeRes();
  await businessController.updateService(req({ price: 180 }, { id: serviceId }), res, next);
  assert.equal(doc.services[0].price, 180);

  res = fakeRes();
  await businessController.addStaff(req({ name: 'Arun', role: 'Barber', services: [serviceId] }), res, next);
  assert.equal(res.statusCode, 201);
  assert.equal(doc.staff.length, 1);
  const staffId = String(doc.staff[0]._id);
  assert.equal(String(doc.staff[0].services[0]), serviceId);

  res = fakeRes();
  await businessController.updateStaff(req({ isActive: false }, { id: staffId }), res, next);
  assert.equal(doc.staff[0].isActive, false);

  res = fakeRes();
  await businessController.deleteService(req({}, { id: serviceId }), res, next);
  assert.equal(doc.services.length, 0);
  assert.equal(doc.staff[0].services.length, 0, 'service delete cascades to staff');

  res = fakeRes();
  await businessController.deleteStaff(req({}, { id: staffId }), res, next);
  assert.equal(doc.staff.length, 0);

  // Validation
  res = fakeRes();
  await businessController.addService(req({ name: 'Bad', price: -5 }), res, next);
  assert.equal(res.statusCode, 400);
});

test('crowd analytics endpoint returns data (analytics page loads)', async () => {
  Business.findOne = async () => ({ _id: 'biz-own', name: 'Salon' });
  const res = fakeRes();
  await businessController.getCrowdAnalytics(
    { user: { _id: 'owner1' } }, res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  assert.ok(Array.isArray(res.body.hourly));
});

test('reminder is claimed atomically and sent once', async () => {
  const { getTodayRange, nowMinutesIST, minutesToTime } = helpers;
  const slot = minutesToTime(Math.min(nowMinutesIST() + 30, 23 * 60 + 59));
  const appt = {
    _id: 'appt1', user: { _id: 'cust1', name: 'Cust' }, business: 'biz1',
    service: 'Haircut', date: getTodayRange().start, timeSlot: slot,
  };
  Appointment.find = () => ({
    populate: () => ({ select: async () => [appt] }),
  });
  let claimed = false;
  Appointment.findOneAndUpdate = async () => {
    if (claimed) return null;
    claimed = true;
    return appt;
  };
  Business.findById = () => ({ select: async () => ({ name: 'Salon' }) });
  const { sendAppointmentReminders } = require('../services/reminderService');
  const before = notifyCount;
  await sendAppointmentReminders();
  await sendAppointmentReminders();
  assert.equal(notifyCount - before, 1);
});

test('client API contract: every *API.method used in pages exists', () => {
  const clientSrc = path.join(__dirname, '..', '..', 'client', 'src');
  const apiJs = fs.readFileSync(path.join(clientSrc, 'services', 'api.js'), 'utf8');
  const defined = new Set();
  for (const match of apiJs.matchAll(/export const (\w+API) = \{([\s\S]*?)\n\};/g)) {
    for (const method of match[2].matchAll(/^\s{2}(\w+):/gm)) {
      defined.add(`${match[1]}.${method[1]}`);
    }
  }
  const used = new Set();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(jsx|js)$/.test(entry.name) && !full.endsWith(path.join('services', 'api.js'))) {
        const text = fs.readFileSync(full, 'utf8');
        for (const match of text.matchAll(/\b(\w+API)\.(\w+)\s*\(/g)) {
          used.add(`${match[1]}.${match[2]}`);
        }
      }
    }
  };
  walk(clientSrc);
  const missing = [...used].filter((u) => !defined.has(u));
  assert.deepEqual(missing, [], `missing client API methods: ${missing.join(', ')}`);
});
