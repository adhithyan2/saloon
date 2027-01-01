/**
 * Haircut-styles backend tests.
 *
 * Covers: catalogue validity, service matching/enrichment, GET
 * /api/salon/styles (seeded + not-seeded), guest slot booking and
 * walk-in join with/without styleId, invalid style rejection, style
 * snapshot persistence on Appointment + Queue, style-only service
 * inference, tracking payload style, owner walk-in + dashboard queue
 * style fields. Models are in-memory fakes (no live MongoDB).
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
  formatDate: () => '2027-01-08',
  sendViaProvider: async () => ({ ok: true, provider: 'console', messageId: '' }),
  logMessage: async () => {},
});
stubModule('services/pushService.js', { sendUserPush: async () => {}, getVapidPublicKey: () => 'test' });
stubModule('socket/queueHandler.js', {
  emitToBusiness: () => {},
  emitToUser: () => {},
  broadcastQueueRefresh: async () => {},
});

const express = require('express');
const Business = require('../models/Business');
const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const Counter = require('../models/Counter');
const CustomerProfile = require('../models/CustomerProfile');
const Bill = require('../models/Bill');
const Payment = require('../models/Payment');
const Expense = require('../models/Expense');
const Product = require('../models/Product');
const guestController = require('../controllers/guestController');
const customerController = require('../controllers/customerController');
const businessController = require('../controllers/businessController');
const {
  HAIRCUT_STYLES, STYLE_CATEGORIES, STYLE_MAINTENANCE_LEVELS, STYLE_LENGTHS,
  STYLE_SERVICE_HINTS, getStyleById, matchServiceForStyle,
} = require('../config/haircutStyles');
const { decorateEntry } = require('../services/queueService');
const { istDateKey, getTodayRange } = require('../utils/helpers');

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
      { _id: 'svc-haircut-premium', name: 'Haircut Premium', price: 300, duration: 45, isAvailable: true },
      { _id: 'svc-beard', name: 'Beard Trim', price: 100, duration: 20, isAvailable: true },
      { _id: 'svc-combo', name: 'Haircut + Beard', price: 220, duration: 45, isAvailable: true },
    ],
    staff: [
      {
        _id: 'staff-arun', name: 'Arun', role: 'Barber', isActive: true,
        services: ['svc-haircut', 'svc-haircut-premium', 'svc-beard', 'svc-combo'],
        holidays: [], availability: ALL_DAYS(),
      },
      {
        _id: 'staff-bala', name: 'Bala', role: 'Barber', isActive: true,
        services: ['svc-haircut'], holidays: [], availability: ALL_DAYS(),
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
  const salon = salonFixture();
  store = {
    salon, appointments: [], queues: [], profiles: [], counters: new Map(),
    bills: [], payments: [], expenses: [], products: [],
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
  Product.find = (filter) => chain(store.products.filter((r) => matches(r, filter)));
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
const getStyles = async () => {
  const res = fakeRes();
  await customerController.getStyles({}, res, (e) => { throw e; });
  return res;
};
const ownerWalkIn = async (body) => {
  const res = fakeRes();
  await businessController.addWalkIn(
    { user: { _id: 'owner1', role: 'owner' }, body }, res, (e) => { throw e; }
  );
  return res;
};

test('catalogue: 10 curated styles with valid, unique, complete fields', () => {
  const expected = {
    'low-fade': ['Low Fade', 'fade'],
    'mid-fade': ['Mid Fade', 'fade'],
    'high-fade': ['High Fade', 'fade'],
    'french-crop': ['French Crop', 'short'],
    pompadour: ['Pompadour', 'classic'],
    quiff: ['Quiff', 'classic'],
    'buzz-cut': ['Buzz Cut', 'short'],
    'side-part': ['Side Part', 'classic'],
    'textured-fringe': ['Textured Fringe', 'short'],
    'beard-trim': ['Beard Trim', 'beard'],
  };
  assert.equal(HAIRCUT_STYLES.length, 10);
  assert.equal(new Set(HAIRCUT_STYLES.map((s) => s.id)).size, 10, 'unique ids');
  for (const style of HAIRCUT_STYLES) {
    const [name, category] = expected[style.id] || [];
    assert.equal(style.name, name, style.id);
    assert.equal(style.category, category, style.id);
    assert.ok(STYLE_CATEGORIES.includes(style.category));
    assert.ok(STYLE_MAINTENANCE_LEVELS.includes(style.maintenance), style.id);
    assert.ok(STYLE_LENGTHS.includes(style.length), style.id);
    assert.ok(STYLE_SERVICE_HINTS.includes(style.serviceHint), style.id);
    assert.equal(style.serviceHint, style.id === 'beard-trim' ? 'beard' : 'haircut', style.id);
    assert.equal(style.image, `/styles/${style.id}.jpg`, style.id);
    assert.ok(style.description.length > 20, style.id);
    assert.ok(style.alt.length > 10, style.id);
    assert.ok(Array.isArray(style.hairTypes) && style.hairTypes.length > 0, style.id);
    assert.ok(Number.isInteger(style.durationMin) && style.durationMin > 0, style.id);
    assert.equal(getStyleById(style.id), style);
    assert.equal(getStyleById(` ${style.id.toUpperCase()} `), style, 'lookup trims/case-folds');
  }
  assert.equal(getStyleById('mohawk'), null);
  assert.equal(getStyleById(42), null);
});

test('service matching: pure haircut/beard win over combo, plainest name wins', () => {
  const services = salonFixture().services;
  assert.equal(matchServiceForStyle(getStyleById('low-fade'), services)._id, 'svc-haircut');
  assert.equal(matchServiceForStyle(getStyleById('beard-trim'), services)._id, 'svc-beard');
  assert.equal(
    matchServiceForStyle({ serviceHint: 'combo' }, services)._id, 'svc-combo',
    'combo hint matches Haircut + Beard'
  );
  assert.equal(
    matchServiceForStyle({ serviceHint: 'combo' }, [{ _id: 'x', name: 'Combo Offer', price: 1 }])._id, 'x'
  );
  // Unavailable services never match; no candidate -> null.
  const unavailable = services.map((s) => ({ ...s, isAvailable: false }));
  assert.equal(matchServiceForStyle(getStyleById('low-fade'), unavailable), null);
  assert.equal(matchServiceForStyle(getStyleById('low-fade'), []), null);
  assert.equal(matchServiceForStyle(getStyleById('beard-trim'), [services[0]]), null);
});

test('GET styles: catalogue enriched with matched service + price', async () => {
  setup();
  const res = await getStyles();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.salonSeeded, true);
  assert.deepEqual(res.body.categories, ['fade', 'classic', 'short', 'beard']);
  assert.equal(res.body.styles.length, 10);

  const lowFade = res.body.styles.find((s) => s.id === 'low-fade');
  assert.equal(lowFade.name, 'Low Fade');
  assert.equal(lowFade.image, '/styles/low-fade.jpg');
  assert.equal(lowFade.serviceId, 'svc-haircut');
  assert.equal(lowFade.serviceName, 'Haircut');
  assert.equal(lowFade.price, 150);
  assert.equal(lowFade.pricePaise, 15000);
  assert.deepEqual(lowFade.service, {
    id: 'svc-haircut', _id: 'svc-haircut', name: 'Haircut',
    price: 150, pricePaise: 15000, duration: 30,
  });

  const beard = res.body.styles.find((s) => s.id === 'beard-trim');
  assert.equal(beard.serviceId, 'svc-beard');
  assert.equal(beard.price, 100);
  assert.equal(beard.pricePaise, 10000);
});

test('GET styles before setup: catalogue still returned, price null, no 503', async () => {
  setup();
  Business.findOne = () => chain(null);
  let res = await getStyles();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.salonSeeded, false);
  assert.equal(res.body.styles.length, 10);
  for (const style of res.body.styles) {
    assert.equal(style.service, null, style.id);
    assert.equal(style.serviceId, null, style.id);
    assert.equal(style.price, null, style.id);
    assert.equal(style.pricePaise, null, style.id);
    assert.equal(style.image, `/styles/${style.id}.jpg`, style.id);
  }

  // Even a failing salon lookup must not take the gallery down.
  Business.findOne = () => { throw new Error('db down'); };
  res = await getStyles();
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.styles.length, 10);
  assert.equal(res.body.styles[0].price, null);
});

test('guest slot booking with styleId snapshots style on appointment + queue', async () => {
  setup();
  const res = await book({
    name: 'Ravi', phone: '9876543210', serviceId: 'svc-haircut',
    staffId: 'staff-arun', date: futureDateKey(3), timeSlot: '10:00',
    styleId: 'low-fade',
  });
  assert.equal(res.statusCode, 201);
  const expectedStyle = { id: 'low-fade', name: 'Low Fade', image: '/styles/low-fade.jpg' };
  assert.deepEqual(res.body.style, expectedStyle);
  assert.deepEqual(res.body.appointment.style, expectedStyle);
  assert.deepEqual(res.body.queue.style, expectedStyle);
  assert.equal(res.body.appointment.styleId, 'low-fade');
  assert.equal(res.body.queue.styleId, 'low-fade');
  assert.equal(res.body.queue.styleName, 'Low Fade');
  assert.equal(res.body.queue.styleImage, '/styles/low-fade.jpg');
  assert.deepEqual(res.body.tracking.style, expectedStyle);

  assert.equal(store.appointments[0].styleId, 'low-fade');
  assert.equal(store.appointments[0].styleName, 'Low Fade');
  assert.equal(store.appointments[0].styleImage, '/styles/low-fade.jpg');
  assert.equal(store.queues[0].styleId, 'low-fade');
  assert.equal(store.queues[0].styleName, 'Low Fade');
  assert.equal(store.queues[0].styleImage, '/styles/low-fade.jpg');
});

test('guest booking with style only infers the matched salon service', async () => {
  setup();
  const res = await book({
    name: 'Beard Guest', phone: '9000000101',
    date: futureDateKey(2), timeSlot: '11:00', styleId: 'beard-trim',
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.appointment.serviceId, 'svc-beard');
  assert.equal(res.body.appointment.serviceName, 'Beard Trim');
  assert.equal(res.body.appointment.priceSnapshotPaise, 10000);
  assert.equal(res.body.queue.serviceId, 'svc-beard');
  assert.equal(res.body.style.id, 'beard-trim');
  assert.equal(store.appointments[0].styleId, 'beard-trim');
  assert.equal(store.queues[0].styleId, 'beard-trim');
});

test('invalid styleId is a 400 on book, join and owner walk-in; nothing created', async () => {
  setup();
  const date = futureDateKey(2);
  for (const styleId of ['mohawk', 42, { id: 'low-fade' }]) {
    const res = await book({
      name: 'Ravi', phone: '9876543210', serviceId: 'svc-haircut',
      date, timeSlot: '10:00', styleId,
    });
    assert.equal(res.statusCode, 400, JSON.stringify(styleId));
    assert.match(res.body.message, /style/i);
  }
  let res = await join({
    name: 'Ravi', phone: '9876543210', serviceId: 'svc-haircut', styleId: 'nope',
  });
  assert.equal(res.statusCode, 400);
  res = await ownerWalkIn({ name: 'Ravi', serviceId: 'svc-haircut', styleId: 'nope' });
  assert.equal(res.statusCode, 400);
  assert.equal(store.appointments.length, 0);
  assert.equal(store.queues.length, 0);
});

test('booking without style is unchanged: style null everywhere', async () => {
  setup();
  const res = await book({
    name: 'Plain Guest', phone: '9000000102', serviceId: 'svc-haircut',
    date: futureDateKey(2), timeSlot: '12:00',
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.style, null);
  assert.equal(res.body.appointment.style, null);
  assert.equal(res.body.queue.style, null);
  assert.equal(res.body.appointment.styleId, null);
  assert.equal(res.body.queue.styleId, null);
  assert.equal(res.body.tracking.style, null);
  assert.equal(res.body.tracking.styleId, null);
  assert.ok(!store.appointments[0].styleId);
  assert.ok(!store.queues[0].styleId);

  // Empty-string styleId also means "no style".
  const joined = await join({
    name: 'Plain Walkin', phone: '9000000103', serviceId: 'svc-haircut', styleId: '',
  });
  assert.equal(joined.statusCode, 201);
  assert.equal(joined.body.style, null);
});

test('guest walk-in join with style: queue snapshot + tracking includes style', async () => {
  setup();
  const res = await join({
    name: 'Walk In', phone: '9000000104', serviceId: 'svc-haircut', styleId: 'french-crop',
  });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body.style, {
    id: 'french-crop', name: 'French Crop', image: '/styles/french-crop.jpg',
  });
  assert.equal(store.queues[0].styleId, 'french-crop');
  assert.equal(store.queues[0].styleName, 'French Crop');
  assert.equal(store.queues[0].styleImage, '/styles/french-crop.jpg');

  const tracked = await track(res.body.queue.id, '9000000104');
  assert.equal(tracked.statusCode, 200);
  assert.deepEqual(tracked.body.tracking.style, {
    id: 'french-crop', name: 'French Crop', image: '/styles/french-crop.jpg',
  });
  assert.equal(tracked.body.tracking.styleId, 'french-crop');
  assert.equal(tracked.body.tracking.styleName, 'French Crop');
  assert.equal(tracked.body.tracking.styleImage, '/styles/french-crop.jpg');
});

test('owner walk-in with style: snapshot stored, queue payload carries style', async () => {
  setup();
  const res = await ownerWalkIn({
    name: 'Owner Guest', phone: '9000000105', serviceId: 'svc-haircut',
    staffId: 'staff-arun', styleId: 'quiff',
  });
  assert.equal(res.statusCode, 201);
  assert.deepEqual(res.body.style, { id: 'quiff', name: 'Quiff', image: '/styles/quiff.jpg' });
  assert.deepEqual(res.body.queue.style, { id: 'quiff', name: 'Quiff', image: '/styles/quiff.jpg' });
  assert.equal(res.body.queue.styleId, 'quiff');
  assert.equal(res.body.queue.styleName, 'Quiff');
  assert.equal(res.body.queue.styleImage, '/styles/quiff.jpg');
  assert.deepEqual(res.body.tracking.style, { id: 'quiff', name: 'Quiff', image: '/styles/quiff.jpg' });
  assert.equal(store.queues[0].styleId, 'quiff');

  // Style-only owner walk-in infers the service too.
  const beard = await ownerWalkIn({ name: 'Beard Walkin', styleId: 'beard-trim' });
  assert.equal(beard.statusCode, 201);
  assert.equal(beard.body.queue.serviceId, 'svc-beard');
  assert.equal(beard.body.queue.styleId, 'beard-trim');
});

test('owner dashboard queue entries include style fields', async () => {
  setup();
  const joined = await join({
    name: 'Dash Guest', phone: '9000000106', serviceId: 'svc-haircut', styleId: 'mid-fade',
  });
  assert.equal(joined.statusCode, 201);
  const plain = await join({
    name: 'Dash Plain', phone: '9000000107', serviceId: 'svc-haircut',
  });
  assert.equal(plain.statusCode, 201);
  // A styled slot booking shown in today's appointments too.
  const booked = await book({
    name: 'Dash Booked', phone: '9000000110', serviceId: 'svc-haircut',
    date: futureDateKey(1), timeSlot: '10:00', styleId: 'high-fade',
  });
  assert.equal(booked.statusCode, 201);
  store.appointments[0].date = getTodayRange().start;

  const res = fakeRes();
  await businessController.getDashboard(
    { user: { _id: 'owner1', role: 'owner' } }, res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queue.length, 2);
  const styled = res.body.queue.find((q) => q._id === joined.body.queue.id);
  assert.deepEqual(styled.style, { id: 'mid-fade', name: 'Mid Fade', image: '/styles/mid-fade.jpg' });
  assert.equal(styled.styleId, 'mid-fade');
  assert.equal(styled.styleName, 'Mid Fade');
  assert.equal(styled.styleImage, '/styles/mid-fade.jpg');
  const unstyled = res.body.queue.find((q) => q._id === plain.body.queue.id);
  assert.equal(unstyled.style, null);
  assert.equal(unstyled.styleId, '');
  assert.equal(res.body.todayAppointments.length, 1);
  assert.deepEqual(res.body.todayAppointments[0].style, {
    id: 'high-fade', name: 'High Fade', image: '/styles/high-fade.jpg',
  });
  assert.equal(res.body.todayAppointments[0].styleId, 'high-fade');
});

test('decorateEntry normalises legacy entries and falls back to appointment style', () => {
  const legacy = decorateEntry({ _id: 'q1', tokenNumber: 1, status: 'waiting' }, store?.salon || salonFixture());
  assert.equal(legacy.style, null);
  assert.equal(legacy.styleId, '');
  assert.equal(legacy.styleName, '');
  assert.equal(legacy.styleImage, '');

  const fromAppointment = decorateEntry({
    _id: 'q2', tokenNumber: 2, status: 'waiting',
    appointment: { styleId: 'buzz-cut', styleName: 'Buzz Cut', styleImage: '/styles/buzz-cut.jpg' },
  }, salonFixture());
  assert.deepEqual(fromAppointment.style, {
    id: 'buzz-cut', name: 'Buzz Cut', image: '/styles/buzz-cut.jpg',
  });
  assert.equal(fromAppointment.styleId, 'buzz-cut');
});

test('HTTP surface: GET /api/salon/styles and guest book with styleId', async () => {
  setup();
  const app = express();
  app.use(express.json());
  app.use('/api/salon', require('../routes/salon'));
  app.use('/api/guest', require('../routes/guest'));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const stylesRes = await fetch(`${base}/api/salon/styles`);
    assert.equal(stylesRes.status, 200);
    const stylesBody = await stylesRes.json();
    assert.equal(stylesBody.styles.length, 10);
    assert.equal(stylesBody.styles.find((s) => s.id === 'pompadour').price, 150);

    const bookRes = await fetch(`${base}/api/guest/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Http Guest', phone: '9000000108', serviceId: 'svc-haircut',
        date: futureDateKey(2), timeSlot: '10:00', styleId: 'side-part',
      }),
    });
    assert.equal(bookRes.status, 201);
    const booked = await bookRes.json();
    assert.deepEqual(booked.style, {
      id: 'side-part', name: 'Side Part', image: '/styles/side-part.jpg',
    });
    assert.equal(booked.tracking.style.id, 'side-part');

    const badRes = await fetch(`${base}/api/guest/book`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Http Guest', phone: '9000000109', serviceId: 'svc-haircut',
        date: futureDateKey(2), timeSlot: '11:00', styleId: 'mohawk',
      }),
    });
    assert.equal(badRes.status, 400);
  } finally {
    server.close();
  }
});

/* ---------------- style finder (photo + guided questions) ---------------- */

const {
  recommendStyles, scoreStyle, normalizeAnswers,
} = require('../services/styleFinderService');
const { resolveCustomerPhotoInput, getStyleById: styleById } = require('../config/haircutStyles');

test('finder scoring: oval + straight + short + low maintenance ranks easy styles top', () => {
  const ranked = recommendStyles({
    faceShape: 'oval', hairType: 'straight', length: 'short',
    maintenance: 'low', beard: 'clean-shave', vibe: 'natural',
  });
  assert.equal(ranked.length, 10);
  const topIds = ranked.slice(0, 3).map((s) => s.id);
  assert.ok(topIds.includes('french-crop'), `top3=${topIds}`);
  assert.ok(topIds.includes('buzz-cut'), `top3=${topIds}`);
  assert.equal(ranked[0].matchPercent, 100);
  assert.ok(ranked[0].reasons.includes('Suits oval face'));
  assert.ok(ranked[0].reasons.includes('Low maintenance'));
  // Beard service must not be recommended to a clean-shave guest on top.
  assert.notEqual(ranked[0].id, 'beard-trim');
  for (const row of ranked) {
    assert.ok(row.matchPercent >= 0 && row.matchPercent <= 100);
  }
});

test('finder scoring: beard preference boosts beard trim; not-sure is neutral', () => {
  const beardy = recommendStyles({
    faceShape: 'oval', hairType: 'straight', length: 'short',
    maintenance: 'low', beard: 'grow', vibe: 'classic',
  });
  assert.equal(beardy[0].id, 'beard-trim');
  assert.ok(beardy[0].reasons.some((r) => /beard/i.test(r)));

  // All not-sure: nothing scored, catalogue order preserved, 0% (no fake match).
  const unsure = recommendStyles({
    faceShape: 'not-sure', hairType: 'not-sure', length: 'not-sure',
    maintenance: 'not-sure', beard: 'not-sure', vibe: 'not-sure',
  });
  assert.deepEqual(unsure.map((s) => s.id), HAIRCUT_STYLES.map((s) => s.id));
  assert.ok(unsure.every((s) => s.matchPercent === 0 && s.reasons.length === 0));

  // One answered attribute only: max is that attribute's weight.
  const faceOnly = scoreStyle(styleById('mid-fade'), { faceShape: 'round' });
  assert.equal(faceOnly.matchPercent, 100);
  const faceMiss = scoreStyle(styleById('buzz-cut'), { faceShape: 'round' });
  assert.equal(faceMiss.matchPercent, 0);
  assert.deepEqual(normalizeAnswers({ faceShape: 'banana', vibe: 'SHARP' }),
    { faceShape: null, hairType: null, length: null, maintenance: null, beard: null, vibe: 'sharp' });
});

test('finder catalogue metadata: every style has faceShapes, beardFriendly, vibe', () => {
  for (const style of HAIRCUT_STYLES) {
    assert.ok(style.faceShapes.length > 0, style.id);
    assert.equal(typeof style.beardFriendly, 'boolean', style.id);
    assert.ok(style.vibe.length > 0, style.id);
  }
});

test('customer photo consent: stored only with explicit consent, own uploads only', () => {
  assert.deepEqual(resolveCustomerPhotoInput({ customerPhotoUrl: '/uploads/selfie.jpg' }),
    { customerPhotoUrl: '' });
  assert.deepEqual(resolveCustomerPhotoInput({
    shareCustomerPhoto: true, customerPhotoUrl: '/uploads/selfie.jpg',
  }), { customerPhotoUrl: '/uploads/selfie.jpg' });
  assert.ok(resolveCustomerPhotoInput({
    shareCustomerPhoto: true, customerPhotoUrl: 'https://evil.example/x.jpg',
  }).error);
  assert.ok(resolveCustomerPhotoInput({
    shareCustomerPhoto: true, customerPhotoUrl: '/uploads/../secret.jpg',
  }).error);
});

test('guest booking with consented photo persists on appointment + queue + tracking', async () => {
  setup();
  const res = await book({
    name: 'Photo Guest', phone: '9000000201', serviceId: 'svc-haircut',
    date: futureDateKey(2), timeSlot: '10:00', styleId: 'low-fade',
    shareCustomerPhoto: true, customerPhotoUrl: '/uploads/selfie-1.jpg',
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.customerPhotoUrl, '/uploads/selfie-1.jpg');
  assert.equal(store.appointments[0].customerPhotoUrl, '/uploads/selfie-1.jpg');
  assert.equal(store.queues[0].customerPhotoUrl, '/uploads/selfie-1.jpg');
  assert.equal(res.body.tracking.customerPhotoUrl, '/uploads/selfie-1.jpg');
  const decorated = decorateEntry(store.queues[0], store.salon);
  assert.equal(decorated.customerPhotoUrl, '/uploads/selfie-1.jpg');
});

test('guest booking without consent stores no photo even if a URL is sent', async () => {
  setup();
  const res = await book({
    name: 'Private Guest', phone: '9000000202', serviceId: 'svc-haircut',
    date: futureDateKey(2), timeSlot: '10:00', styleId: 'low-fade',
    customerPhotoUrl: '/uploads/selfie-2.jpg',
  });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.customerPhotoUrl, '');
  assert.equal(store.appointments[0].customerPhotoUrl, '');
  assert.equal(store.queues[0].customerPhotoUrl, '');
});

test('guest booking with consented external photo URL is rejected, nothing created', async () => {
  setup();
  const res = await book({
    name: 'Bad Photo', phone: '9000000203', serviceId: 'svc-haircut',
    date: futureDateKey(2), timeSlot: '10:00',
    shareCustomerPhoto: true, customerPhotoUrl: 'https://evil.example/x.jpg',
  });
  assert.equal(res.statusCode, 400);
  assert.equal(store.appointments.length, 0);
  assert.equal(store.queues.length, 0);
});

test('http: recommend endpoint ranks styles; guest photo upload validates type', async () => {
  setup();
  const app = express();
  app.use(express.json());
  app.use('/api/salon', require('../routes/salon'));
  app.use('/api/guest', require('../routes/guest'));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const recRes = await fetch(`${base}/api/salon/styles/recommend`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        answers: {
          faceShape: 'oval', hairType: 'straight', length: 'short',
          maintenance: 'low', beard: 'clean-shave', vibe: 'natural',
        },
      }),
    });
    assert.equal(recRes.status, 200);
    const rec = await recRes.json();
    assert.equal(rec.method, 'guided-questions');
    assert.equal(rec.recommendations.length, 10);
    assert.equal(rec.recommendations[0].matchPercent, 100);
    assert.ok(rec.recommendations[0].reasons.length > 0);
    assert.equal(rec.recommendations.find((s) => s.id === 'low-fade').price, 150);

    // Invalid upload type rejected.
    const badForm = new FormData();
    badForm.append('image', new Blob(['not an image'], { type: 'text/plain' }), 'x.txt');
    const badUpload = await fetch(`${base}/api/guest/photo`, { method: 'POST', body: badForm });
    assert.equal(badUpload.status, 400);

    // Valid tiny PNG accepted and served from /uploads.
    const png = Buffer.from(
      '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
      + '0000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
      'hex'
    );
    const form = new FormData();
    form.append('image', new Blob([png], { type: 'image/png' }), 'selfie.png');
    const uploadRes = await fetch(`${base}/api/guest/photo`, { method: 'POST', body: form });
    assert.equal(uploadRes.status, 201);
    const uploaded = await uploadRes.json();
    assert.match(uploaded.url, /^\/uploads\/[\w.-]+\.png$/);
    // Clean up the test upload from disk.
    const fs = require('fs');
    const pathMod = require('path');
    const file = pathMod.join(__dirname, '..', 'uploads', pathMod.basename(uploaded.url));
    if (fs.existsSync(file)) fs.unlinkSync(file);
  } finally {
    server.close();
  }
});
