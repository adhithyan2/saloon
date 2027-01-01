/**
 * Phase 2 acceptance tests: owner-only permissions, schedules,
 * per-barber conflicts, any-barber auto-assign. (Barber/customer login
 * accounts were removed in the guest-booking redesign; legacy accounts
 * can no longer sign in and registration is closed.)
 * No live MongoDB in this environment: models are stubbed with in-memory
 * fakes preserving the semantics under test (same approach as Phase 0/1).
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

const User = require('../models/User');
const Business = require('../models/Business');
const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const { requireBusinessAccess, requireOwner, requireOwnQueue, authorize } = require('../middleware/auth');
const authController = require('../controllers/authController');
const guestController = require('../controllers/guestController');
const Counter = require('../models/Counter');
const CustomerProfile = require('../models/CustomerProfile');
const { checkBooking, getSlotGrid, staffOffersService } = require('../services/availabilityService');
const { istDateKey } = require('../utils/helpers');

function fakeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

// Thenable query chain fake (select/populate/sort/lean all return itself).
function chain(result) {
  const q = {
    select: () => q,
    populate: () => q,
    sort: () => q,
    lean: () => q,
    limit: () => q,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
  };
  return q;
}

const DAY = () => ({ open: '09:00', close: '21:00', off: false, breakStart: '', breakEnd: '' });
const ALL_DAYS = () => ({
  monday: DAY(), tuesday: DAY(), wednesday: DAY(), thursday: DAY(),
  friday: DAY(), saturday: DAY(), sunday: DAY(),
});

function futureDateKey(days = 7) {
  const base = Date.parse(`${istDateKey()}T00:00:00Z`) + days * 86400000;
  return new Date(base).toISOString().slice(0, 10);
}

function salonFixture() {
  const haircut = { _id: 'svc-haircut', name: 'Haircut', price: 150, duration: 30, isAvailable: true };
  const shave = { _id: 'svc-shave', name: 'Shave', price: 100, duration: 30, isAvailable: true };
  const arunAvail = ALL_DAYS();
  for (const d of Object.values(arunAvail)) { d.breakStart = '13:00'; d.breakEnd = '14:00'; }
  const arun = {
    _id: 'staff-arun', name: 'Arun', role: 'Barber', isActive: true,
    services: ['svc-haircut'], holidays: [], availability: arunAvail,
  };
  const bala = {
    _id: 'staff-bala', name: 'Bala', role: 'Barber', isActive: true,
    services: ['svc-haircut', 'svc-shave'], holidays: [], availability: ALL_DAYS(),
  };
  const business = {
    _id: 'biz1',
    name: 'Test Salon',
    owner: 'owner1',
    isActive: true,
    approvalStatus: 'approved',
    businessStatus: 'active',
    services: [haircut, shave],
    staff: [arun, bala],
    openingHours: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
      .map((day) => ({ day, open: '09:00', close: '21:00', closed: false })),
    timeSlots: { open: '09:00', close: '21:00', interval: 30 },
    payments: { requirePayment: false, advanceAmount: 0, paymentMode: 'both' },
    appointmentSettings: { advanceBookingEnabled: true, maxAdvanceBookingDays: 30 },
  };
  return { business, haircut, shave, arun, bala };
}

function fakeAppointmentModel(bookedRows) {
  return { find: () => chain(bookedRows) };
}

test('registration is closed for every role; legacy staff link fields remain for old data', async () => {
  assert.ok(User.schema.path('role').enumValues.includes('staff'));
  assert.ok(User.schema.paths.business);
  assert.ok(User.schema.paths.staffId);
  const idx = User.schema.indexes().find(([f, o]) => f.business && f.staffId && o.unique);
  assert.ok(idx, 'unique {business, staffId} index missing');

  let createCalled = false;
  User.create = async () => { createCalled = true; };
  for (const role of ['customer', 'staff', 'owner', 'admin']) {
    const res = fakeRes();
    await authController.register(
      { body: { name: 'X', email: 'x@example.com', password: 'password123', role } },
      res,
      (e) => { throw e; }
    );
    assert.equal(res.statusCode, 410, `role=${role} registration must be closed`);
    assert.equal(res.body.code, 'REGISTRATION_DISABLED');
  }
  assert.equal(createCalled, false, 'no account is ever created by registration');
});

test('permission middleware: owner-only business access, non-owner surfaces 403', async () => {
  const { business } = salonFixture();
  Business.findOne = async ({ owner }) => (owner === 'owner1' ? business : null);
  Business.findById = async (id) => (id === 'biz1' ? business : null);

  const run = async (mw, req) => {
    const res = fakeRes();
    let nexted = false;
    await mw(req, res, () => { nexted = true; });
    return { res, nexted, req };
  };

  // Owner passes and gets the salon attached.
  let r = await run(requireBusinessAccess, { user: { _id: 'owner1', role: 'owner' } });
  assert.equal(r.nexted, true);
  assert.equal(r.req.business._id, 'biz1');

  // Legacy customer/staff accounts and other owners are rejected.
  r = await run(requireBusinessAccess, { user: { _id: 'c1', role: 'customer' } });
  assert.equal(r.res.statusCode, 403);
  r = await run(requireBusinessAccess, { user: { _id: 'u-arun', role: 'staff', business: 'biz1', staffId: 'staff-arun' } });
  assert.equal(r.res.statusCode, 403);
  r = await run(requireBusinessAccess, { user: { _id: 'owner2', role: 'owner' } });
  assert.equal(r.res.statusCode, 403);

  // Owner-only guard + authorize('owner') both block non-owners.
  r = await run(requireOwner, { user: { role: 'staff' } });
  assert.equal(r.res.statusCode, 403);
  r = await run(requireOwner, { user: { role: 'owner' } });
  assert.equal(r.nexted, true);
  r = await run(authorize('owner'), { user: { role: 'customer' } });
  assert.equal(r.res.statusCode, 403);
  r = await run(authorize('owner'), { user: { role: 'owner' } });
  assert.equal(r.nexted, true);
});

test('requireOwnQueue: owner any entry in own salon, cross-business 403', async () => {
  const { business } = salonFixture();
  const entries = {
    q1: { _id: 'q1', business: 'biz1', staffId: 'staff-arun', status: 'waiting' },
    q2: { _id: 'q2', business: 'biz1', staffId: 'staff-bala', status: 'waiting' },
    q3: { _id: 'q3', business: 'other-biz', staffId: 'staff-arun', status: 'waiting' },
  };
  Queue.findById = (id) => chain(entries[id] || null);

  const run = async (user, id) => {
    const req = { user, business, params: { id } };
    const res = fakeRes();
    let nexted = false;
    await requireOwnQueue(req, res, () => { nexted = true; });
    return { res, nexted, req };
  };
  const owner = { _id: 'owner1', role: 'owner' };

  assert.equal((await run(owner, 'q1')).nexted, true);
  assert.equal((await run(owner, 'q2')).nexted, true); // any barber's entry
  assert.equal((await run(owner, 'q3')).res.statusCode, 403); // another business
  assert.equal((await run(owner, 'missing')).res.statusCode, 404);
});

test('login: only the owner succeeds; legacy customer/staff and deactivated owner rejected', async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-test-secret-test-secret';
  const account = (role, isActive = true) => ({
    _id: `u-${role}`, email: `${role}@example.com`, role, isActive,
    comparePassword: async (pw) => pw === 'password123',
    toJSON() { return { _id: this._id, email: this.email, role: this.role }; },
  });
  const login = async (user, password = 'password123') => {
    User.findOne = async () => user;
    const res = fakeRes();
    await authController.login(
      { body: { email: user.email, password } }, res, (e) => { throw e; }
    );
    return res;
  };

  let res = await login(account('owner'));
  assert.equal(res.statusCode, 200);
  assert.ok(res.body.token);
  assert.equal(res.body.user.role, 'owner');

  for (const role of ['customer', 'staff']) {
    res = await login(account(role));
    assert.equal(res.statusCode, 403, `${role} login must be rejected`);
    assert.equal(res.body.code, 'OWNER_ONLY');
    assert.equal(res.body.token, undefined);
  }

  res = await login(account('owner', false));
  assert.equal(res.statusCode, 403); // deactivated owner
  res = await login(account('owner'), 'wrong-password');
  assert.equal(res.statusCode, 401);
});

test('conflicts: same barber blocked, other barber same time OK, duration overlap', async () => {
  const { business, haircut, arun, bala } = salonFixture();
  const date = futureDateKey();
  const booked = [{ _id: 'a1', timeSlot: '10:00', durationSnapshot: 30, staffId: 'staff-arun', service: 'Haircut' }];
  const model = fakeAppointmentModel(booked);
  const base = { business, serviceDoc: haircut, date, AppointmentModel: model };

  let r = await checkBooking({ ...base, staffDoc: arun, timeSlot: '10:00' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 409); // double-booking same barber

  r = await checkBooking({ ...base, staffDoc: bala, timeSlot: '10:00' });
  assert.equal(r.ok, true); // other barber same time is fine

  r = await checkBooking({ ...base, staffDoc: arun, timeSlot: '10:30' });
  assert.equal(r.ok, true); // right after is fine

  const longService = { ...haircut, duration: 60 };
  r = await checkBooking({ ...base, serviceDoc: longService, staffDoc: arun, timeSlot: '09:30' });
  assert.equal(r.ok, false); // 09:30+60 overlaps 10:00 booking
  assert.equal(r.status, 409);
});

test('break, holiday, off-day and unqualified barber are rejected; slots reflect it', async () => {
  const { business, haircut, shave, arun, bala } = salonFixture();
  const date = futureDateKey();
  const model = fakeAppointmentModel([]);
  const base = { business, serviceDoc: haircut, date, AppointmentModel: model };

  // Arun break 13:00-14:00: start inside, overlap into, and after.
  assert.equal((await checkBooking({ ...base, staffDoc: arun, timeSlot: '13:00' })).ok, false);
  assert.equal((await checkBooking({ ...base, staffDoc: arun, timeSlot: '12:45' })).ok, false);
  assert.equal((await checkBooking({ ...base, staffDoc: arun, timeSlot: '14:00' })).ok, true);
  assert.equal((await checkBooking({ ...base, staffDoc: bala, timeSlot: '13:00' })).ok, true);

  // Unqualified: Arun does not offer Shave.
  assert.equal(staffOffersService(arun, shave._id), false);
  const unqualified = await checkBooking({ ...base, serviceDoc: shave, staffDoc: arun, timeSlot: '11:00' });
  assert.equal(unqualified.ok, false);
  assert.match(unqualified.message, /does not offer/);

  // Holiday: Arun off that date, Bala still bookable; Arun slots all unavailable.
  arun.holidays = [date];
  assert.equal((await checkBooking({ ...base, staffDoc: arun, timeSlot: '11:00' })).ok, false);
  assert.equal((await checkBooking({ ...base, staffDoc: bala, timeSlot: '11:00' })).ok, true);
  let grid = await getSlotGrid(business, date, arun, { serviceId: haircut._id, serviceDuration: 30, AppointmentModel: model });
  assert.ok(grid.length > 0 && grid.every((s) => !s.available));
  grid = await getSlotGrid(business, date, null, { serviceId: haircut._id, serviceDuration: 30, AppointmentModel: model });
  assert.ok(grid.some((s) => s.available)); // any-barber still has Bala
  arun.holidays = [];

  // Weekly off day.
  const weekday = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'][
    new Date(`${date}T00:00:00Z`).getUTCDay()
  ];
  arun.availability[weekday].off = true;
  assert.equal((await checkBooking({ ...base, staffDoc: arun, timeSlot: '11:00' })).ok, false);
  arun.availability[weekday].off = false;
});

test('any-barber auto-assign: least-booked free qualified barber, rejects when all busy', async () => {
  const { business, haircut, shave } = salonFixture();
  const date = futureDateKey();

  // Arun already has a booking that day, Bala none: both free at 11:00 -> Bala.
  let model = fakeAppointmentModel([
    { _id: 'a1', timeSlot: '09:00', durationSnapshot: 30, staffId: 'staff-arun', service: 'Haircut' },
  ]);
  let r = await checkBooking({ business, serviceDoc: haircut, staffDoc: null, date, timeSlot: '11:00', AppointmentModel: model });
  assert.equal(r.ok, true);
  assert.equal(r.staffDoc._id, 'staff-bala');

  // Shave only Bala offers: auto-assign must pick Bala even if Arun is free.
  r = await checkBooking({ business, serviceDoc: shave, staffDoc: null, date, timeSlot: '11:00', AppointmentModel: fakeAppointmentModel([]) });
  assert.equal(r.ok, true);
  assert.equal(r.staffDoc._id, 'staff-bala');

  // Both busy at 10:00 -> rejected, never double-booked.
  model = fakeAppointmentModel([
    { _id: 'a1', timeSlot: '10:00', durationSnapshot: 30, staffId: 'staff-arun', service: 'Haircut' },
    { _id: 'a2', timeSlot: '10:00', durationSnapshot: 30, staffId: 'staff-bala', service: 'Haircut' },
  ]);
  r = await checkBooking({ business, serviceDoc: haircut, staffDoc: null, date, timeSlot: '10:00', AppointmentModel: model });
  assert.equal(r.ok, false);
  assert.equal(r.status, 409);

  // Slot grid: 10:00 unavailable for any-barber, 10:30 available.
  const grid = await getSlotGrid(business, date, null, {
    serviceId: haircut._id, serviceDuration: 30, AppointmentModel: model,
  });
  assert.equal(grid.find((s) => s.time === '10:00').available, false);
  assert.equal(grid.find((s) => s.time === '10:30').available, true);
});

test('guest booking: double-booking rejected, any-barber persists assignment + token', async () => {
  const { business } = salonFixture();
  business.queueSettings = { maxDailyTokens: 100, maxQueuePerCustomer: 0, isPaused: false };
  business.settings = { tokenPrefix: 'T-', queueMergePolicy: 'token_order' };
  const date = futureDateKey();
  Business.findOne = () => chain(business);
  const booked = [{ _id: 'a1', timeSlot: '10:00', durationSnapshot: 30, staffId: 'staff-arun', service: 'Haircut' }];
  Appointment.find = () => chain(booked);
  let created = null;
  let createdQueue = null;
  Appointment.create = async (doc) => { created = { _id: 'new1', save: async () => created, ...doc }; return created; };
  Queue.create = async (doc) => { createdQueue = { _id: 'q-new', ...doc }; return createdQueue; };
  Queue.countDocuments = async () => 0;
  Queue.find = () => chain([]);
  Queue.findById = async () => createdQueue;
  Counter.findOne = async () => ({ seq: 0 });
  Counter.create = async (doc) => doc;
  Counter.findOneAndUpdate = async () => ({ seq: 5 });
  CustomerProfile.findOne = async () => null;
  CustomerProfile.create = async (doc) => ({ _id: 'cp1', visitCount: 0, ...doc });
  CustomerProfile.findById = async () => null;
  Appointment.findById = async () => created;
  Business.findById = () => chain(business);
  const book = async (body) => {
    const res = fakeRes();
    await guestController.bookGuest(
      { body: { name: 'Guest', phone: '9876543210', ...body } }, res, (e) => { throw e; }
    );
    return res;
  };

  // Same barber + time as existing booking -> 409, nothing created.
  created = null;
  let res = await book({ service: 'Haircut', date, timeSlot: '10:00', staffId: 'staff-arun' });
  assert.equal(res.statusCode, 409);
  assert.equal(created, null);

  // Other barber same time -> booked with that barber + token persisted.
  res = await book({ service: 'Haircut', date, timeSlot: '10:00', staffId: 'staff-bala' });
  assert.equal(res.statusCode, 201);
  assert.equal(created.staffId, 'staff-bala');
  assert.equal(created.staffName, 'Bala');
  assert.equal(created.user, null, 'guest booking has no account');
  assert.equal(created.customerPhone, '9876543210');
  assert.equal(res.body.queue.tokenNumber, 5);
  assert.equal(res.body.queue.tokenLabel, 'T-5');
  assert.equal(createdQueue.appointment, 'new1');

  // Any barber at 10:00 -> auto-assigned to free Bala and persisted.
  res = await book({ service: 'Haircut', date, timeSlot: '10:00' });
  assert.equal(res.statusCode, 201);
  assert.equal(created.staffId, 'staff-bala');

  // Unqualified barber for Shave -> 400.
  res = await book({ service: 'Shave', date, timeSlot: '11:00', staffId: 'staff-arun' });
  assert.equal(res.statusCode, 400);
});
