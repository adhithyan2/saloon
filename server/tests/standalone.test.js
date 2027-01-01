/**
 * Standalone single-salon acceptance tests.
 *
 * Proves the marketplace/multi-business surface is gone and the salon
 * resolves server-side: GET /api/salon (redacted), 503 before setup,
 * deleted marketplace + customer/staff-login endpoints 404, guest
 * booking + walk-in queue join without any business id or account,
 * registration closed, and the role enum has no admin/business roles.
 * Models are stubbed in-process (no live MongoDB). Run: npm test
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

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
const User = require('../models/User');
const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const Review = require('../models/Review');
const Counter = require('../models/Counter');
const CustomerProfile = require('../models/CustomerProfile');
const authController = require('../controllers/authController');
const guestController = require('../controllers/guestController');
const { istDateKey } = require('../utils/helpers');

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}
function chain(result) {
  const q = {
    select: () => q, populate: () => q, sort: () => q, lean: () => q, limit: () => q,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return q;
}
const DAY = () => ({ open: '09:00', close: '21:00', off: false, breakStart: '', breakEnd: '' });
const ALL_DAYS = () => ({
  monday: DAY(), tuesday: DAY(), wednesday: DAY(), thursday: DAY(),
  friday: DAY(), saturday: DAY(), sunday: DAY(),
});
function salonFixture() {
  return {
    _id: 'salon1', name: "Men's Salon", owner: 'owner1', isActive: true,
    businessStatus: 'active', avgServiceTime: 30,
    services: [{ _id: 'svc-haircut', name: 'Haircut', price: 150, duration: 30, isAvailable: true }],
    staff: [{
      _id: 'staff-arun', name: 'Arun', role: 'Barber', phone: '9876543210',
      isActive: true, services: ['svc-haircut'], holidays: [], availability: ALL_DAYS(),
    }],
    openingHours: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
      .map((day) => ({ day, open: '09:00', close: '21:00', closed: false })),
    timeSlots: { open: '09:00', close: '21:00', interval: 30 },
    payments: { requirePayment: false, advanceAmount: 0, paymentMode: 'both', upiId: 'salon@upi', upiQrCode: 'qr-data' },
    queueSettings: { mergePolicy: 'token_order' },
    appointmentSettings: { advanceBookingEnabled: true, maxAdvanceBookingDays: 30 },
    settings: { timezone: 'Asia/Kolkata', tokenPrefix: 'T-' },
  };
}
function futureDateKey(days = 7) {
  const base = Date.parse(`${istDateKey()}T00:00:00Z`) + days * 86400000;
  return new Date(base).toISOString().slice(0, 10);
}

test('roles: customer/owner/staff only — no admin or business role', () => {
  assert.deepEqual([...User.schema.path('role').enumValues].sort(), ['customer', 'owner', 'staff']);
});

test('registration is closed: no customer/staff/owner account can self-register', async () => {
  let createCalled = false;
  User.create = async () => { createCalled = true; };
  for (const role of ['customer', 'owner', 'staff', 'admin', 'business']) {
    const res = fakeRes();
    await authController.register(
      { body: { name: 'X', email: `${role}@example.com`, password: 'password123', role } },
      res, (e) => { throw e; }
    );
    assert.equal(res.statusCode, 410, `role=${role} must not self-register`);
    assert.equal(res.body.code, 'REGISTRATION_DISABLED');
  }
  assert.equal(createCalled, false);
});

test('GET /api/salon serves the one salon, redacted; 503 before setup', async () => {
  const salon = salonFixture();
  Business.findOne = () => chain(salon);
  Queue.countDocuments = async () => 2;
  Queue.findOne = () => chain({ tokenNumber: 3 });
  Review.find = () => chain([]);

  const app = express();
  app.use('/api/salon', require('../routes/salon'));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const ok = await fetch(`${base}/api/salon`);
    assert.equal(ok.status, 200);
    const body = await ok.json();
    assert.equal(body.salon.name, "Men's Salon");
    assert.equal(body.salon.owner, undefined, 'owner redacted');
    assert.equal(body.salon.queueSettings, undefined, 'queue settings redacted');
    assert.equal(body.salon.appointmentSettings, undefined, 'appointment settings redacted');
    assert.equal(body.salon.staff[0].phone, undefined, 'barber phone redacted');
    assert.equal(body.salon.payments.upiId, undefined, 'UPI id redacted from public view');
    assert.equal(body.salon.payments.upiQrCode, undefined, 'UPI QR redacted from public view');
    assert.equal(body.liveQueue.waiting, 2);
    assert.equal(body.liveQueue.currentToken, 3);

    Business.findOne = () => chain(null);
    const missing = await fetch(`${base}/api/salon`);
    assert.equal(missing.status, 503);
    assert.equal((await missing.json()).code, 'SALON_NOT_SETUP');
  } finally {
    server.close();
  }
});

test('deleted marketplace/admin + customer/staff-login endpoints return 404', async () => {
  const app = express();
  app.use('/api/auth', require('../routes/auth'));
  app.use('/api/guest', require('../routes/guest'));
  app.use('/api/owner', require('../routes/owner'));
  app.use('/api/salon', require('../routes/salon'));
  const server = app.listen(0);
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const gone = [
      '/api/admin/users', '/api/admin/businesses', '/api/admin/dashboard',
      '/api/customer/nearby', '/api/customer/explore', '/api/customer/compare',
      '/api/customer/business/salon1', '/api/customer/crowd/salon1',
      '/api/business/dashboard', '/api/business/analytics',
      '/api/maps/directions', '/api/smart-arrival/plan',
      '/api/owner/analytics', '/api/owner/crowd-analytics',
      // Guest-booking redesign: no customer or barber login surface.
      '/api/customer/dashboard', '/api/customer/profile', '/api/customer/reviews',
      '/api/staff/day', '/api/owner/staff-accounts',
      '/api/appointments', '/api/queue', '/api/queue/my',
      '/api/auth/send-otp', '/api/auth/verify-phone',
      '/api/salon/verify/q1',
    ];
    for (const p of gone) {
      const r = await fetch(`${base}${p}`);
      assert.equal(r.status, 404, `${p} should be 404, got ${r.status}`);
    }
    // Staff-account management is gone for writes too.
    const post = await fetch(`${base}/api/owner/staff-accounts`, { method: 'POST' });
    assert.equal(post.status, 404);
  } finally {
    server.close();
  }
  // Route/controller files for deleted surfaces are gone from disk.
  for (const f of ['routes/admin.js', 'routes/maps.js', 'routes/smartArrival.js',
    'controllers/adminController.js', 'services/crowdAnalyticsService.js',
    'services/recommendationService.js', 'scripts/createAdmin.js',
    'routes/customer.js', 'routes/staff.js', 'routes/appointments.js', 'routes/queue.js',
    'controllers/appointmentController.js', 'controllers/queueController.js',
    'controllers/staffController.js']) {
    assert.equal(fs.existsSync(path.join(__dirname, '..', f)), false, `${f} should be deleted`);
  }
});

test('client source has no approval-workflow remnants', () => {
  // Regression: DashboardPage used an undefined `notApproved` variable
  // after the approval workflow was removed, blanking the owner dashboard.
  const clientSrc = path.join(__dirname, '..', '..', 'client', 'src');
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  for (const file of walk(clientSrc).filter((f) => /\.(jsx?|tsx?)$/.test(f))) {
    const src = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(src, /notApproved|approvalStatus|isApproved/,
      `${path.relative(clientSrc, file)} still references the removed approval workflow`);
  }
});

test('guest booking without business id or account resolves the salon and issues a token', async () => {
  const salon = salonFixture();
  Business.findOne = () => chain(salon);
  Business.findById = () => chain(salon);
  Appointment.find = () => chain([]);
  let created = null;
  let createdQueue = null;
  Appointment.create = async (doc) => { created = { _id: 'appt1', save: async () => created, ...doc }; return created; };
  Appointment.findById = async () => created;
  Queue.create = async (doc) => { createdQueue = { _id: 'q1', ...doc }; return createdQueue; };
  Queue.countDocuments = async () => 0;
  Queue.find = () => chain([]);
  Queue.findById = async () => createdQueue;
  Counter.findOne = async () => ({ seq: 0 });
  Counter.create = async (doc) => doc;
  Counter.findOneAndUpdate = async () => ({ seq: 1 });
  CustomerProfile.findOne = async () => null;
  CustomerProfile.create = async (doc) => ({ _id: 'cp1', visitCount: 0, ...doc });
  CustomerProfile.findById = async () => null;

  const res = fakeRes();
  await guestController.bookGuest(
    { body: { name: 'Guest', phone: '9876543210', service: 'Haircut', date: futureDateKey(), timeSlot: '10:00', staffId: 'staff-arun' } },
    res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 201);
  assert.equal(String(created.business), 'salon1', 'salon attached server-side');
  assert.equal(created.staffId, 'staff-arun');
  assert.equal(created.user, null, 'no customer account');
  assert.equal(res.body.queue.tokenLabel, 'T-1');
  assert.equal(res.body.trackingUrl, '/track/q1?phone=9876543210');

  // Before setup: clear 503, no crash, nothing created.
  Business.findOne = () => chain(null);
  created = null;
  const res2 = fakeRes();
  await guestController.bookGuest(
    { body: { name: 'Guest', phone: '9876543210', service: 'Haircut', date: futureDateKey(), timeSlot: '10:00' } },
    res2, (e) => { throw e; }
  );
  assert.equal(res2.statusCode, 503);
  assert.equal(res2.body.code, 'SALON_NOT_SETUP');
  assert.equal(created, null);
});

test('guest walk-in join without business id or account issues a token for the salon', async () => {
  const salon = salonFixture();
  Business.findOne = () => chain(salon);
  Business.findById = () => chain(salon);
  Queue.countDocuments = async () => 0;
  Queue.find = () => chain([]);
  let createdQueue = null;
  Queue.create = async (doc) => { createdQueue = { _id: 'q1', ...doc }; return createdQueue; };
  Queue.findById = async () => createdQueue;
  Counter.findOne = async () => ({ seq: 0 });
  Counter.create = async (doc) => doc;
  Counter.findOneAndUpdate = async () => ({ seq: 1 });
  CustomerProfile.findOne = async () => null;
  CustomerProfile.create = async (doc) => ({ _id: 'cp1', visitCount: 0, ...doc });
  CustomerProfile.findById = async () => null;
  Appointment.findById = async () => null;

  const res = fakeRes();
  await guestController.joinGuestQueue(
    { body: { name: 'Walk In', phone: '9000000000', service: 'Haircut' } },
    res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 201);
  assert.equal(String(createdQueue.business), 'salon1');
  assert.equal(createdQueue.tokenNumber, 1);
  assert.equal(createdQueue.user, null);
  assert.equal(createdQueue.source, 'walkin');
});
