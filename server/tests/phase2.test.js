/**
 * Phase 2 acceptance tests: barber accounts, permissions, schedules,
 * per-barber conflicts, any-barber auto-assign.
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
stubModule('services/crowdAnalyticsService.js', {
  getCrowdAnalytics: async () => ({ source: 'insufficient' }),
  buildBestTimes: async () => ({ best: [] }),
  getExpectedQueue: async () => ({ expectedQueue: 0 }),
});

const User = require('../models/User');
const Business = require('../models/Business');
const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const { requireBusinessAccess, requireOwner, requireOwnQueue, authorize } = require('../middleware/auth');
const authController = require('../controllers/authController');
const staffController = require('../controllers/staffController');
const appointmentController = require('../controllers/appointmentController');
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

test('staff role + link fields exist; registration cannot self-select staff', async () => {
  assert.ok(User.schema.path('role').enumValues.includes('staff'));
  assert.ok(User.schema.paths.business);
  assert.ok(User.schema.paths.staffId);
  const idx = User.schema.indexes().find(([f, o]) => f.business && f.staffId && o.unique);
  assert.ok(idx, 'unique {business, staffId} index missing');

  let created = null;
  User.findOne = async () => null;
  User.create = async (doc) => {
    created = doc;
    return { _id: 'u1', ...doc, toJSON() { return { _id: 'u1', role: doc.role }; } };
  };
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  const res = fakeRes();
  await authController.register(
    { body: { name: 'X', email: 'x@example.com', password: 'password123', role: 'staff' } },
    res,
    (e) => { throw e; }
  );
  assert.equal(res.statusCode, 201);
  assert.equal(created.role, 'customer'); // staff self-registration blocked
});

test('permission middleware: barber own business only, owner-only surfaces 403', async () => {
  const { business, arun } = salonFixture();
  Business.findOne = async ({ owner }) => (owner === 'owner1' ? business : null);
  Business.findById = async (id) => (id === 'biz1' ? business : null);

  const run = async (mw, req) => {
    const res = fakeRes();
    let nexted = false;
    await mw(req, res, () => { nexted = true; });
    return { res, nexted, req };
  };

  // Linked barber passes and gets business + staffMember attached.
  let r = await run(requireBusinessAccess, { user: { _id: 'u-arun', role: 'staff', business: 'biz1', staffId: 'staff-arun' } });
  assert.equal(r.nexted, true);
  assert.equal(r.req.staffMember.name, 'Arun');

  // Customer and unlinked staff are rejected.
  r = await run(requireBusinessAccess, { user: { _id: 'c1', role: 'customer' } });
  assert.equal(r.res.statusCode, 403);
  r = await run(requireBusinessAccess, { user: { _id: 'u-x', role: 'staff', business: 'biz1', staffId: 'staff-gone' } });
  assert.equal(r.res.statusCode, 403);

  // Inactive barber subdocument is rejected.
  arun.isActive = false;
  r = await run(requireBusinessAccess, { user: { _id: 'u-arun', role: 'staff', business: 'biz1', staffId: 'staff-arun' } });
  assert.equal(r.res.statusCode, 403);
  arun.isActive = true;

  // Owner-only guard + existing authorize('business') both block barbers
  // (profile/settings/reports routes keep authorize('business')).
  r = await run(requireOwner, { user: { role: 'staff' } });
  assert.equal(r.res.statusCode, 403);
  r = await run(requireOwner, { user: { role: 'business' } });
  assert.equal(r.nexted, true);
  r = await run(authorize('business'), { user: { role: 'staff' } });
  assert.equal(r.res.statusCode, 403);
  r = await run(authorize('business'), { user: { role: 'business' } });
  assert.equal(r.nexted, true);
});

test('requireOwnQueue: barber own entry only, owner any entry in business', async () => {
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
  const arunUser = { _id: 'u-arun', role: 'staff', business: 'biz1', staffId: 'staff-arun' };

  assert.equal((await run(arunUser, 'q1')).nexted, true); // own
  assert.equal((await run(arunUser, 'q2')).res.statusCode, 403); // another barber
  assert.equal((await run(arunUser, 'q3')).res.statusCode, 403); // another business
  assert.equal((await run({ _id: 'owner1', role: 'business' }, 'q2')).nexted, true); // owner
  assert.equal((await run({ _id: 'owner1', role: 'business' }, 'q3')).res.statusCode, 403);
  assert.equal((await run(arunUser, 'missing')).res.statusCode, 404);
});

test('owner creates/resets/deactivates barber login; deactivated cannot log in', async () => {
  const { business } = salonFixture();
  Business.findOne = async () => business;
  const users = [];
  User.findOne = async (q) => users.find((u) =>
    (q.email && u.email === q.email)
    || (q.staffId && String(u.staffId) === String(q.staffId))) || null;
  User.create = async (doc) => {
    const u = { _id: `u${users.length + 1}`, ...doc, createdAt: new Date(), save: async () => u };
    users.push(u);
    return u;
  };
  User.findById = async (id) => users.find((u) => u._id === id) || null;
  const ownerReq = (body, params = {}) => ({ user: { _id: 'owner1', role: 'business' }, body, params });

  // Create
  let res = fakeRes();
  await staffController.createStaffAccount(
    ownerReq({ staffId: 'staff-arun', email: 'Arun@Example.com', password: 'barberpass1' }), res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.account.role, 'staff');
  assert.equal(res.body.account.email, 'arun@example.com');
  assert.equal(res.body.account.staffId, 'staff-arun');
  assert.equal(res.body.account.password, undefined); // never returned

  // Duplicate login for same barber + short password + unknown staff
  res = fakeRes();
  await staffController.createStaffAccount(
    ownerReq({ staffId: 'staff-arun', email: 'other@example.com', password: 'barberpass1' }), res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 400);
  res = fakeRes();
  await staffController.createStaffAccount(
    ownerReq({ staffId: 'staff-bala', email: 'bala@example.com', password: 'short' }), res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 400);
  res = fakeRes();
  await staffController.createStaffAccount(
    ownerReq({ staffId: 'nope', email: 'bala@example.com', password: 'barberpass1' }), res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 404);

  // Reset password + deactivate
  const accountId = users[0]._id;
  res = fakeRes();
  await staffController.updateStaffAccount(
    ownerReq({ password: 'newbarberpass2', isActive: false }, { userId: accountId }), res, (e) => { throw e; }
  );
  assert.equal(res.body.account.isActive, false);
  assert.equal(users[0].password, 'newbarberpass2'); // hashed by pre-save hook in real DB

  // Deactivated barber login blocked
  User.findOne = async () => ({
    _id: accountId, email: 'arun@example.com', role: 'staff', isActive: false,
    comparePassword: async () => true,
  });
  res = fakeRes();
  await authController.login(
    { body: { email: 'arun@example.com', password: 'newbarberpass2' } }, res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 403);
});

test('barber day view queries only own appointments and queue', async () => {
  const { business, arun } = salonFixture();
  const queries = [];
  Appointment.find = (q) => { queries.push(['appointment', q]); return chain([{ _id: 'a1', timeSlot: '10:00' }]); };
  Queue.find = (q) => {
    queries.push(['queue', q]);
    return chain([
      { _id: 'q1', tokenNumber: 1, status: 'waiting' },
      { _id: 'q2', tokenNumber: 2, status: 'completed' },
    ]);
  };
  const res = fakeRes();
  await staffController.getStaffDay(
    {
      user: { _id: 'u-arun', role: 'staff', business: 'biz1', staffId: 'staff-arun' },
      business,
      staffMember: arun,
    },
    res,
    (e) => { throw e; }
  );
  assert.equal(res.body.staff.name, 'Arun');
  assert.equal(res.body.appointments.length, 1);
  assert.equal(res.body.queue.length, 2);
  assert.equal(res.body.stats.waiting, 1);
  assert.equal(res.body.stats.completed, 1);
  for (const [, q] of queries) {
    assert.equal(q.business, 'biz1');
    assert.equal(q.staffId, 'staff-arun'); // own day only
  }
  // Owner cannot use the staff day endpoint as a barber.
  const res2 = fakeRes();
  await staffController.getStaffDay(
    { user: { _id: 'owner1', role: 'business' }, business, staffMember: arun }, res2, (e) => { throw e; }
  );
  assert.equal(res2.statusCode, 403);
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

test('booking controller: double-booking rejected, any-barber persists assignment', async () => {
  const { business } = salonFixture();
  const date = futureDateKey();
  Business.findById = () => chain(business);
  const booked = [{ _id: 'a1', timeSlot: '10:00', durationSnapshot: 30, staffId: 'staff-arun', service: 'Haircut' }];
  Appointment.find = () => chain(booked);
  let created = null;
  Appointment.create = async (doc) => { created = { _id: 'new1', ...doc }; return created; };
  const customer = { _id: 'cust1', name: 'Cust', phone: '', role: 'customer' };
  const book = async (body) => {
    const res = fakeRes();
    await appointmentController.createAppointment({ user: customer, body }, res, (e) => { throw e; });
    return res;
  };

  // Same barber + time as existing booking -> 409, nothing created.
  created = null;
  let res = await book({ business: 'biz1', service: 'Haircut', date, timeSlot: '10:00', staff: 'staff-arun' });
  assert.equal(res.statusCode, 409);
  assert.equal(created, null);

  // Other barber same time -> booked with that barber persisted.
  res = await book({ business: 'biz1', service: 'Haircut', date, timeSlot: '10:00', staff: 'staff-bala' });
  assert.equal(res.statusCode, 201);
  assert.equal(created.staffId, 'staff-bala');
  assert.equal(created.staffName, 'Bala');

  // Any barber at 10:00 -> auto-assigned to free Bala and persisted.
  res = await book({ business: 'biz1', service: 'Haircut', date, timeSlot: '10:00' });
  assert.equal(res.statusCode, 201);
  assert.equal(created.staffId, 'staff-bala');

  // Unqualified barber for Shave -> 400.
  res = await book({ business: 'biz1', service: 'Shave', date, timeSlot: '11:00', staff: 'staff-arun' });
  assert.equal(res.statusCode, 400);
});

test('reschedule conflict rejected; free slot reschedules and keeps barber', async () => {
  const { business } = salonFixture();
  const date = futureDateKey();
  Business.findById = () => chain(business);
  Queue.findOne = async () => null;
  const booked = [
    { _id: 'a1', timeSlot: '10:00', durationSnapshot: 30, staffId: 'staff-arun', service: 'Haircut' },
    { _id: 'a2', timeSlot: '12:00', durationSnapshot: 30, staffId: 'staff-arun', service: 'Haircut' },
  ];
  Appointment.find = () => chain(booked);
  const appt = {
    _id: 'a1', user: 'cust1', business: 'biz1', service: 'Haircut', serviceId: 'svc-haircut',
    staffId: 'staff-arun', staffName: 'Arun', date: new Date(`${date}T00:00:00Z`),
    timeSlot: '10:00', status: 'confirmed', tokenNumber: null,
    save: async () => appt,
  };
  Appointment.findById = async () => appt;
  const customer = { _id: 'cust1', name: 'Cust', role: 'customer' };

  // Move onto Arun's 12:00 booking -> 409, original kept.
  let res = fakeRes();
  await appointmentController.rescheduleAppointment(
    { user: customer, params: { id: 'a1' }, body: { date, timeSlot: '12:00' } }, res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 409);
  assert.equal(appt.timeSlot, '10:00');

  // Move to a free slot -> OK, barber kept.
  res = fakeRes();
  await appointmentController.rescheduleAppointment(
    { user: customer, params: { id: 'a1' }, body: { date, timeSlot: '11:00' } }, res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(appt.timeSlot, '11:00');
  assert.equal(appt.staffId, 'staff-arun');
});
