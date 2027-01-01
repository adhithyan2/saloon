/**
 * Guest-booking acceptance tests (no customer account, owner-only login).
 *
 * Covers: guest slot booking -> queue token (today + future date),
 * duplicate slot rejection, walk-in token, phone-verified tracking
 * (ahead decreases, isNext exactly at 1, wrong phone 404), regular
 * customer recognition by phone, registration closed + customer/staff
 * login rejected, guest review by phone, owner dashboard amounts, and
 * redacted guest socket payloads. Models are in-memory fakes (no live
 * MongoDB in this environment). Run: npm test
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

function stubModule(relPath, exportsObj) {
  const abs = require.resolve(path.join(__dirname, '..', relPath));
  require.cache[abs] = { id: abs, filename: abs, loaded: true, exports: exportsObj };
}
const notifyCalls = [];
stubModule('services/notificationService.js', {
  notifyUser: async (args) => { notifyCalls.push(args); return { ok: true }; },
  createInAppNotification: async () => null,
  formatDate: () => '2027-01-08',
  sendViaProvider: async () => ({ ok: true, provider: 'console', messageId: '' }),
  logMessage: async () => {},
});
stubModule('services/pushService.js', { sendUserPush: async () => {}, getVapidPublicKey: () => 'test' });
// Real socket payload builder first, then stub broadcasts for controllers.
const { guestTrackingPayload } = require('../socket/queueHandler');
stubModule('socket/queueHandler.js', {
  emitToBusiness: () => {},
  emitToUser: () => {},
  broadcastQueueRefresh: async () => {},
});

const express = require('express');
const Business = require('../models/Business');
const User = require('../models/User');
const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const Counter = require('../models/Counter');
const CustomerProfile = require('../models/CustomerProfile');
const Bill = require('../models/Bill');
const Payment = require('../models/Payment');
const Expense = require('../models/Expense');
const Review = require('../models/Review');
const guestController = require('../controllers/guestController');
const authController = require('../controllers/authController');
const businessController = require('../controllers/businessController');
const { istDateKey, nowMinutesIST, minutesToTime, getTodayRange } = require('../utils/helpers');

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
    set() { return this; },
  };
}
function chain(result) {
  const q = {
    select: () => q, populate: () => q, sort: () => q, lean: () => q, limit: () => q, skip: () => q,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return q;
}

// Minimal Mongo-filter matcher for the queries these controllers issue.
function matchValue(value, cond) {
  if (cond && typeof cond === 'object' && !(cond instanceof Date) && !Array.isArray(cond)) {
    return Object.entries(cond).every(([op, operand]) => {
      const v = value instanceof Date ? value.getTime() : value;
      const o = operand instanceof Date ? operand.getTime() : operand;
      switch (op) {
        case '$gte': return v >= o;
        case '$lte': return v <= o;
        case '$gt': return v > o;
        case '$lt': return v < o;
        case '$ne': return String(v) !== String(o);
        case '$in': return operand.some((x) => String(x) === String(value));
        case '$nin': return !operand.some((x) => String(x) === String(value));
        default: return false;
      }
    });
  }
  return String(value) === String(cond);
}
function matches(row, filter = {}) {
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some((sub) => matches(row, sub));
    return matchValue(row[key], cond);
  });
}

const DAY = () => ({ open: '00:00', close: '23:59', off: false, breakStart: '', breakEnd: '' });
const ALL_DAYS = () => ({
  monday: DAY(), tuesday: DAY(), wednesday: DAY(), thursday: DAY(),
  friday: DAY(), saturday: DAY(), sunday: DAY(),
});

function salonFixture() {
  return {
    _id: 'salon1', name: "Men's Salon", owner: 'owner1', isActive: true,
    businessStatus: 'active', avgServiceTime: 30, rating: 0, reviewCount: 0,
    services: [
      { _id: 'svc-haircut', name: 'Haircut', price: 150, duration: 30, isAvailable: true },
      { _id: 'svc-shave', name: 'Shave', price: 100, duration: 30, isAvailable: true },
    ],
    staff: [
      {
        _id: 'staff-arun', name: 'Arun', role: 'Barber', isActive: true,
        services: ['svc-haircut'], holidays: [], availability: ALL_DAYS(),
      },
      {
        _id: 'staff-bala', name: 'Bala', role: 'Barber', isActive: true,
        services: ['svc-haircut', 'svc-shave'], holidays: [], availability: ALL_DAYS(),
      },
    ],
    openingHours: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
      .map((day) => ({ day, open: '00:00', close: '23:59', closed: false })),
    timeSlots: { open: '00:00', close: '23:59', interval: 30 },
    payments: { requirePayment: false, advanceAmount: 0, paymentMode: 'both' },
    queueSettings: { maxDailyTokens: 100, maxQueuePerCustomer: 1, isPaused: false },
    appointmentSettings: { advanceBookingEnabled: true, maxAdvanceBookingDays: 30, gracePeriodMin: 10 },
    settings: { tokenPrefix: 'T-', queueMergePolicy: 'token_order' },
    save: async function save() { return this; },
  };
}

function futureDateKey(days = 3) {
  const base = Date.parse(`${istDateKey()}T00:00:00Z`) + days * 86400000;
  return new Date(base).toISOString().slice(0, 10);
}

let store;
function setup() {
  notifyCalls.length = 0;
  const salon = salonFixture();
  store = {
    salon, appointments: [], queues: [], profiles: [], counters: new Map(),
    bills: [], payments: [], expenses: [], reviews: [],
  };
  let seq = 0;
  const nextId = (prefix) => `${prefix}${(seq += 1)}`;
  const withSave = (doc) => { doc.save = async () => doc; return doc; };

  Business.findOne = () => chain(salon);
  Business.findById = () => chain(salon);

  Appointment.find = (filter) => chain(store.appointments.filter((r) => matches(r, filter)));
  Appointment.create = async (doc) => {
    const row = withSave({ _id: nextId('appt'), createdAt: new Date(), ...doc });
    store.appointments.push(row);
    return row;
  };
  Appointment.findById = (id) => chain(store.appointments.find((r) => String(r._id) === String(id)) || null);
  Appointment.findByIdAndDelete = async (id) => {
    store.appointments = store.appointments.filter((r) => String(r._id) !== String(id));
  };
  Appointment.findByIdAndUpdate = async (id, update) => {
    const row = store.appointments.find((r) => String(r._id) === String(id));
    if (row) Object.assign(row, update.$set || update);
    return row || null;
  };

  Queue.find = (filter) => chain(store.queues.filter((r) => matches(r, filter)));
  Queue.create = async (doc) => {
    const dup = store.queues.some((r) => String(r.business) === String(doc.business)
      && String(r.queueDate) === String(doc.queueDate) && r.tokenNumber === doc.tokenNumber);
    if (dup) { const e = new Error('duplicate token'); e.code = 11000; throw e; }
    const row = withSave({ _id: nextId('q'), createdAt: new Date(), ...doc });
    store.queues.push(row);
    return row;
  };
  Queue.findById = (id) => chain(store.queues.find((r) => String(r._id) === String(id)) || null);
  Queue.findOne = (filter) => {
    const rows = store.queues.filter((r) => matches(r, filter))
      .sort((a, b) => b.tokenNumber - a.tokenNumber);
    return { sort: () => ({ select: async () => rows[0] || null }), then: (res, rej) => Promise.resolve(rows[0] || null).then(res, rej) };
  };
  Queue.countDocuments = async (filter) => store.queues.filter((r) => matches(r, filter)).length;
  Queue.findOneAndUpdate = async (filter, update) => {
    const row = store.queues.find((r) => matches(r, filter));
    if (!row) return null;
    Object.assign(row, update.$set || update);
    return row;
  };

  Counter.findOne = async ({ business, key }) => store.counters.get(`${business}:${key}`) || null;
  Counter.create = async (doc) => {
    const k = `${doc.business}:${doc.key}`;
    if (store.counters.has(k)) { const e = new Error('dup'); e.code = 11000; throw e; }
    store.counters.set(k, { ...doc });
    return store.counters.get(k);
  };
  Counter.findOneAndUpdate = async ({ business, key }, update, opts) => {
    const k = `${business}:${key}`;
    if (!store.counters.has(k)) {
      if (!opts?.upsert) return null;
      store.counters.set(k, { business, key, seq: 0 });
    }
    const doc = store.counters.get(k);
    doc.seq += update.$inc.seq;
    return { ...doc };
  };

  CustomerProfile.findOne = async (filter) => store.profiles.find((r) => matches(r, filter)) || null;
  CustomerProfile.create = async (doc) => {
    const row = withSave({ _id: nextId('cp'), visitCount: 0, totalSpendPaise: 0, ...doc });
    store.profiles.push(row);
    return row;
  };
  CustomerProfile.findById = (id) => chain(store.profiles.find((r) => String(r._id) === String(id)) || null);
  CustomerProfile.find = (filter) => chain(store.profiles.filter((r) => matches(r, filter)));
  CustomerProfile.countDocuments = async (filter) => store.profiles.filter((r) => matches(r, filter)).length;

  Bill.find = (filter) => chain(store.bills.filter((r) => matches(r, filter)));
  Payment.find = (filter) => chain(store.payments.filter((r) => matches(r, filter)));
  Expense.find = (filter) => chain(store.expenses.filter((r) => matches(r, filter)));
  Review.find = (filter) => chain(store.reviews.filter((r) => matches(r, filter)));
  Review.findOne = async (filter) => store.reviews.find((r) => matches(r, filter)) || null;
  Review.create = async (doc) => {
    const row = withSave({ _id: nextId('rev'), createdAt: new Date(), ...doc });
    store.reviews.push(row);
    return row;
  };
  return store;
}

const book = async (body) => {
  const res = fakeRes();
  await guestController.bookGuest({ body }, res, (e) => { throw e; });
  return res;
};
const join = async (body) => {
  const res = fakeRes();
  await guestController.joinGuestQueue({ body }, res, (e) => { throw e; });
  return res;
};
const track = async (queueId, phone) => {
  const res = fakeRes();
  await guestController.trackGuest(
    { params: { queueId }, query: { phone } }, res, (e) => { throw e; }
  );
  return res;
};

test('guest books a future slot: token for that date, tracking + regular fields returned', async () => {
  setup();
  const date = futureDateKey(3);
  const res = await book({
    name: 'Ravi', phone: '+91 98765 43210', serviceId: 'svc-haircut',
    staffId: 'staff-arun', date, timeSlot: '10:00',
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.queue.tokenNumber, 1);
  assert.equal(res.body.queue.tokenLabel, 'T-1');
  assert.equal(res.body.queue.queueDate, date);
  assert.equal(res.body.appointment.date, date);
  assert.equal(res.body.appointment.timeSlot, '10:00');
  assert.equal(res.body.appointment.staffName, 'Arun');
  assert.equal(res.body.appointment.tokenLabel, 'T-1');
  assert.equal(res.body.tracking.aheadCount, 0);
  assert.equal(res.body.tracking.isNext, false);
  assert.equal(res.body.tracking.salonName, "Men's Salon");
  assert.equal(res.body.customer.isRegular, false);
  assert.equal(res.body.customer.isReturning, false);
  assert.equal(res.body.customer.phone, '9876543210', 'phone normalised to 10 digits');
  assert.equal(res.body.trackingUrl, `/track/${res.body.queue.id}?phone=9876543210`);
  assert.equal(store.appointments[0].user, null);
  assert.equal(store.queues[0].status, 'waiting');
  assert.ok(store.counters.has(`salon1:token:${date}`), 'per-date token counter');

  // Tracking works before the day arrives, scoped to that date's queue.
  const tracked = await track(res.body.queue.id, '9876543210');
  assert.equal(tracked.statusCode, 200);
  assert.equal(tracked.body.tracking.queueDate, date);
  assert.equal(tracked.body.tracking.tokenLabel, 'T-1');
});

test('guest books today: checked in with token immediately', async (t) => {
  setup();
  const slotMin = nowMinutesIST() + 120;
  if (slotMin > 23 * 60) { t.skip('too late in the IST day for a today slot'); return; }
  const res = await book({
    name: 'Today Guest', phone: '9000000001', serviceId: 'svc-haircut',
    date: istDateKey(), timeSlot: minutesToTime(slotMin),
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.appointment.status, 'checked_in');
  assert.equal(res.body.queue.queueDate, istDateKey());
  assert.ok(res.body.queue.tokenLabel.startsWith('T-'));
  assert.equal(store.queues[0].queueDate.getTime(), getTodayRange().start.getTime());
});

test('duplicate slot rejected for same barber; other barber and any-barber rules hold', async () => {
  setup();
  const date = futureDateKey(2);
  const first = await book({
    name: 'One', phone: '9000000011', serviceId: 'svc-haircut',
    staffId: 'staff-arun', date, timeSlot: '10:00',
  });
  assert.equal(first.statusCode, 201);

  const dup = await book({
    name: 'Two', phone: '9000000012', serviceId: 'svc-haircut',
    staffId: 'staff-arun', date, timeSlot: '10:00',
  });
  assert.equal(dup.statusCode, 409);
  assert.equal(store.appointments.length, 1, 'rejected booking creates nothing');
  assert.equal(store.queues.length, 1);

  // Any-barber at the same time auto-assigns the free barber.
  const any = await book({
    name: 'Two', phone: '9000000012', serviceId: 'svc-haircut', date, timeSlot: '10:00',
  });
  assert.equal(any.statusCode, 201);
  assert.equal(any.body.appointment.staffId, 'staff-bala');
  assert.equal(any.body.queue.tokenNumber, 2, 'same-date tokens sequence');
  assert.equal(any.body.tracking.aheadCount, 1);
  assert.equal(any.body.tracking.isNext, true);

  // Both barbers busy at 10:00: any-barber booking is rejected, not double-booked.
  const third = await book({
    name: 'Three', phone: '9000000013', serviceId: 'svc-haircut', date, timeSlot: '10:00',
  });
  assert.equal(third.statusCode, 409);
});

test('guest validation: name and 10-digit phone required', async () => {
  setup();
  const date = futureDateKey(2);
  for (const body of [
    { phone: '9876543210', serviceId: 'svc-haircut', date, timeSlot: '10:00' },
    { name: 'Ravi', phone: '12345', serviceId: 'svc-haircut', date, timeSlot: '10:00' },
    { name: 'Ravi', phone: '9876543210', serviceId: 'svc-nope', date, timeSlot: '10:00' },
    { name: 'Ravi', phone: '9876543210', serviceId: 'svc-haircut', date: 'not-a-date', timeSlot: '10:00' },
  ]) {
    const res = await book(body);
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assert.equal(store.appointments.length, 0);
});

test('walk-in guest gets token; same phone cannot hold two active tokens', async () => {
  setup();
  const res = await join({ name: 'Walk In', phone: '9000000021', serviceId: 'svc-haircut' });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.queue.tokenLabel, 'T-1');
  assert.equal(res.body.appointment, null);
  assert.equal(store.queues[0].source, 'walkin');
  assert.equal(store.queues[0].user, null);

  const again = await join({ name: 'Walk In', phone: '9000000021', serviceId: 'svc-shave' });
  assert.equal(again.statusCode, 409);
  assert.equal(store.queues.length, 1);
});

test('tracking: ahead decreases, isNext exactly at 1, one-ahead notified once, called state', async () => {
  setup();
  const guests = [];
  for (const [name, phone] of [['A', '9000000031'], ['B', '9000000032'], ['C', '9000000033']]) {
    const res = await join({ name, phone, serviceId: 'svc-haircut' });
    assert.equal(res.statusCode, 201);
    guests.push({ name, phone, queueId: res.body.queue.id, tokenLabel: res.body.queue.tokenLabel });
  }
  assert.deepEqual(guests.map((g) => g.tokenLabel), ['T-1', 'T-2', 'T-3']);

  let tracked = await track(guests[2].queueId, guests[2].phone);
  assert.equal(tracked.body.tracking.aheadCount, 2);
  assert.equal(tracked.body.tracking.isNext, false);
  assert.ok(tracked.body.tracking.etaMinutes > 0);
  assert.equal(tracked.body.tracking.waitingCount, 3);

  // Owner skips A: C now has exactly one ahead -> isNext + one SMS.
  const entryA = store.queues.find((q) => q._id === guests[0].queueId);
  let res = fakeRes();
  await businessController.skipCustomer(
    { user: { _id: 'owner1', role: 'owner' }, business: store.salon, queueEntry: entryA, params: { id: entryA._id }, body: {} },
    res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  tracked = await track(guests[2].queueId, guests[2].phone);
  assert.equal(tracked.body.tracking.aheadCount, 1);
  assert.equal(tracked.body.tracking.isNext, true);
  const oneAhead = notifyCalls.filter((c) => c.type === 'one_ahead');
  assert.equal(oneAhead.length, 1);
  assert.equal(oneAhead[0].user.phone, `+91${guests[2].phone}`, 'SMS to guest booking phone');

  // Owner calls next (B): B isCalled with 0 ahead; C still 1 ahead, no repeat SMS.
  res = fakeRes();
  await businessController.callNext(
    { user: { _id: 'owner1', role: 'owner' }, business: store.salon, body: {}, params: {} },
    res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queue._id, guests[1].queueId);
  tracked = await track(guests[1].queueId, guests[1].phone);
  assert.equal(tracked.body.tracking.isCalled, true);
  assert.equal(tracked.body.tracking.aheadCount, 0);
  assert.equal(tracked.body.tracking.isNext, false);
  tracked = await track(guests[2].queueId, guests[2].phone);
  assert.equal(tracked.body.tracking.aheadCount, 1);
  assert.equal(tracked.body.tracking.isNext, true);
  assert.equal(tracked.body.tracking.nowServingTokenLabel, 'T-2');
  assert.equal(notifyCalls.filter((c) => c.type === 'one_ahead').length, 1, 'notified once per turn');

  // Owner completes B: C reaches the front.
  const entryB = store.queues.find((q) => q._id === guests[1].queueId);
  res = fakeRes();
  await businessController.completeAppointment(
    { user: { _id: 'owner1', role: 'owner' }, business: store.salon, queueEntry: entryB, params: { id: entryB._id }, body: {} },
    res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  tracked = await track(guests[2].queueId, guests[2].phone);
  assert.equal(tracked.body.tracking.aheadCount, 0);
  assert.equal(tracked.body.tracking.isNext, false);
  assert.equal(tracked.body.tracking.etaMinutes, 0);
});

test('tracking privacy: wrong phone and unknown token both 404 with same message', async () => {
  setup();
  const res = await join({ name: 'Private', phone: '9000000041', serviceId: 'svc-haircut' });
  const wrong = await track(res.body.queue.id, '9000000042');
  assert.equal(wrong.statusCode, 404);
  const unknown = await track('q-does-not-exist', '9000000041');
  assert.equal(unknown.statusCode, 404);
  assert.equal(wrong.body.message, unknown.body.message);
  const noPhone = await track(res.body.queue.id, '');
  assert.equal(noPhone.statusCode, 404);
});

test('regular customer recognised by phone on booking', async () => {
  setup();
  store.profiles.push({
    _id: 'cp-regular', business: 'salon1', name: 'Regular Ravi', phone: '9876543210',
    visitCount: 6, totalSpendPaise: 90000, lastVisitAt: new Date('2026-12-20'),
    save: async function save() { return this; },
  });
  const res = await book({
    name: 'Ravi', phone: '+91 98765 43210', serviceId: 'svc-haircut',
    date: futureDateKey(2), timeSlot: '11:00',
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.customer.isRegular, true);
  assert.equal(res.body.customer.isReturning, true);
  assert.equal(res.body.customer.visitCount, 6);
  assert.equal(res.body.customer.profileId, 'cp-regular');
  assert.equal(store.profiles.length, 1, 'no duplicate profile created');
  assert.equal(store.appointments[0].customerProfile, 'cp-regular');
  assert.equal(store.queues[0].customerProfile, 'cp-regular');
});

test('owner-only auth: register impossible, customer/staff login rejected, owner succeeds', async () => {
  setup();
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret';
  let createCalled = false;
  User.create = async () => { createCalled = true; };
  let res = fakeRes();
  await authController.register(
    { body: { name: 'X', email: 'x@example.com', password: 'password123', role: 'customer' } },
    res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 410);
  assert.equal(createCalled, false);

  const account = (role) => ({
    _id: `u-${role}`, email: `${role}@example.com`, role, isActive: true,
    comparePassword: async () => true,
    toJSON() { return { _id: this._id, role: this.role }; },
  });
  for (const role of ['customer', 'staff']) {
    User.findOne = async () => account(role);
    res = fakeRes();
    await authController.login(
      { body: { email: `${role}@example.com`, password: 'password123' } }, res, (e) => { throw e; }
    );
    assert.equal(res.statusCode, 403, `${role} login rejected`);
    assert.equal(res.body.token, undefined);
  }
  User.findOne = async () => account('owner');
  res = fakeRes();
  await authController.login(
    { body: { email: 'owner@example.com', password: 'password123' } }, res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.token);
});

test('guest review: phone-verified completed visit only, once per visit', async () => {
  setup();
  const joined = await join({ name: 'Reviewer', phone: '9000000051', serviceId: 'svc-haircut' });
  const queueId = joined.body.queue.id;
  const review = async (body) => {
    const res = fakeRes();
    await guestController.createGuestReview({ body }, res, (e) => { throw e; });
    return res;
  };

  // Not completed yet.
  let res = await review({ queueId, phone: '9000000051', rating: 5 });
  assert.equal(res.statusCode, 409);

  store.queues[0].status = 'completed';
  store.queues[0].completedAt = new Date();

  // Wrong phone: same 404 as unknown visit.
  res = await review({ queueId, phone: '9000000052', rating: 5 });
  assert.equal(res.statusCode, 404);
  assert.equal(store.reviews.length, 0);

  res = await review({ queueId, phone: '+91 90000 00051', name: 'Reviewer', rating: 5, comment: 'Great fade' });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.review.displayName, 'Reviewer');
  assert.equal(res.body.review.user, null);
  assert.equal(store.salon.rating, 5);
  assert.equal(store.salon.reviewCount, 1);

  res = await review({ queueId, phone: '9000000051', rating: 4 });
  assert.equal(res.statusCode, 409, 'once per visit');
});

test('owner dashboard: today cash/UPI/bills/dues, month profit, regulars, bookings, live queue', async () => {
  setup();
  const now = new Date();
  store.bills.push(
    {
      _id: 'bill1', business: 'salon1', status: 'paid', totalPaise: 15000, subtotalPaise: 15000,
      balanceDuePaise: 0, createdAt: now, items: [],
    },
    {
      _id: 'bill2', business: 'salon1', status: 'partial', totalPaise: 20000, subtotalPaise: 20000,
      balanceDuePaise: 5000, createdAt: now, items: [],
    }
  );
  store.payments.push(
    { _id: 'pay1', business: 'salon1', kind: 'bill', status: 'verified', method: 'cash', amountPaise: 15000, bill: 'bill1', createdAt: now },
    { _id: 'pay2', business: 'salon1', kind: 'bill', status: 'verified', method: 'upi', amountPaise: 15000, bill: 'bill2', createdAt: now }
  );
  store.expenses.push({
    _id: 'exp1', business: 'salon1', category: 'rent', amountPaise: 10000, date: now,
  });
  store.profiles.push({
    _id: 'cp-regular', business: 'salon1', name: 'Regular Ravi', phone: '9876543210',
    visitCount: 6, totalSpendPaise: 90000, lastVisitAt: now, tags: ['regular'],
  });
  // One booking today + one waiting in the live queue.
  const booked = await book({
    name: 'Dash Guest', phone: '9000000061', serviceId: 'svc-haircut',
    date: futureDateKey(1), timeSlot: '10:00',
  });
  assert.equal(booked.statusCode, 201);
  store.appointments[0].date = getTodayRange().start;
  store.queues[0].queueDate = getTodayRange().start;

  Business.findOne = async () => store.salon;
  const res = fakeRes();
  await businessController.getDashboard(
    { user: { _id: 'owner1', role: 'owner' } }, res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.amounts.today.cashPaise, 15000);
  assert.equal(res.body.amounts.today.upiPaise, 15000);
  assert.equal(res.body.amounts.today.collectedPaise, 30000);
  assert.equal(res.body.amounts.today.billsCount, 2);
  assert.equal(res.body.amounts.today.duesOutstandingPaise, 5000);
  assert.equal(res.body.amounts.today.duesCount, 1);
  assert.equal(res.body.amounts.month.collectedPaise, 30000);
  assert.equal(res.body.amounts.month.expensesPaise, 10000);
  assert.equal(res.body.amounts.month.profitPaise, 20000);
  assert.equal(res.body.regularCustomers.length, 1);
  assert.equal(res.body.regularCustomers[0].name, 'Regular Ravi');
  assert.equal(res.body.regularCustomers[0].visitCount, 6);
  assert.equal(res.body.bookingsTodayCount, 1);
  assert.equal(res.body.liveQueue.waiting, 1);
  assert.ok(Array.isArray(res.body.lowStock));
});

test('guest socket payload is redacted and isNext only at exactly one ahead', () => {
  const state = {
    salonName: "Men's Salon", waiting: 2, currentTokenLabel: 'T-1',
    queuePaused: false, computedAt: 'now',
  };
  const entry = {
    queueId: 'q2', tokenNumber: 2, tokenLabel: 'T-2', status: 'waiting',
    peopleAhead: 1, etaMinutes: 25, serviceName: 'Haircut', staffName: 'Arun',
    customerName: 'Secret Name', phone: '9876543210', whatsappLink: 'https://wa.me/919876543210',
  };
  const payload = guestTrackingPayload(entry, state);
  assert.equal(payload.aheadCount, 1);
  assert.equal(payload.isNext, true);
  assert.equal(payload.isCalled, false);
  const text = JSON.stringify(payload);
  assert.ok(!text.includes('Secret Name'));
  assert.ok(!text.includes('9876543210'));
  assert.ok(!text.includes('wa.me'));

  const called = guestTrackingPayload({ ...entry, status: 'called', peopleAhead: 0 }, state);
  assert.equal(called.isCalled, true);
  assert.equal(called.isNext, false);
  assert.equal(called.aheadCount, 0);
});

test('HTTP surface: public slots, guest book + track without auth', async () => {
  setup();
  const app = express();
  app.use(express.json());
  app.use('/api/salon', require('../routes/salon'));
  app.use('/api/guest', require('../routes/guest'));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const date = futureDateKey(2);
    const slotsRes = await fetch(`${base}/api/salon/slots?date=${date}&serviceId=svc-haircut`);
    assert.equal(slotsRes.status, 200);
    const slotsBody = await slotsRes.json();
    assert.ok(slotsBody.slots.some((s) => s.time === '10:00' && s.available));

    const bookRes = await fetch(`${base}/api/guest/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Http Guest', phone: '9000000071', serviceId: 'svc-haircut', date, timeSlot: '10:00',
      }),
    });
    assert.equal(bookRes.status, 201);
    const booked = await bookRes.json();
    assert.equal(booked.queue.tokenLabel, 'T-1');

    const trackRes = await fetch(`${base}/api/guest/track/${booked.queue.id}?phone=9000000071`);
    assert.equal(trackRes.status, 200);
    assert.equal((await trackRes.json()).tracking.tokenLabel, 'T-1');

    const wrongRes = await fetch(`${base}/api/guest/track/${booked.queue.id}?phone=9000000072`);
    assert.equal(wrongRes.status, 404);
  } finally {
    server.close();
  }
});
