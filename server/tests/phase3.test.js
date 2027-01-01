/**
 * Phase 3 acceptance tests: unified queue ordering, walk-in v2, atomic
 * call-next, service tracking, no-show/late/requeue, pause/caps, token
 * labels/WhatsApp, ETA actuals.
 * No live MongoDB: in-memory fakes preserve the semantics under test
 * (findOneAndUpdate claim is atomic in the fake, as in MongoDB).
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
  redactedPublicState: (s) => ({ businessId: s.businessId }),
});
stubModule('services/crowdAnalyticsService.js', {
  getCrowdAnalytics: async () => ({ source: 'insufficient' }),
  buildBestTimes: async () => ({ best: [] }),
  getExpectedQueue: async () => ({ expectedQueue: 0 }),
});

const Business = require('../models/Business');
const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const Counter = require('../models/Counter');
const CustomerProfile = require('../models/CustomerProfile');
const Bill = require('../models/Bill');
const businessController = require('../controllers/businessController');
const {
  orderQueue, orderWaiting, claimNextQueueEntry, checkQueueEntryAllowed,
  findOrCreateCustomerProfile, normalizePhone, tokenLabel, whatsappTokenLink,
} = require('../services/queueService');
const { averageActualDurations, expectedDurationFor } = require('../services/etaService');
const { appointmentDateTimeIST, istDateKey } = require('../utils/helpers');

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
function salon(overrides = {}) {
  return {
    _id: 'biz1', name: 'Test Salon', owner: 'owner1', approvalStatus: 'approved',
    avgServiceTime: 30,
    services: [
      { _id: 'svc-haircut', name: 'Haircut', price: 150, duration: 30, isAvailable: true },
      { _id: 'svc-shave', name: 'Shave', price: 100, duration: 20, isAvailable: true },
    ],
    staff: [
      { _id: 'staff-arun', name: 'Arun', isActive: true, services: ['svc-haircut'], holidays: [], availability: ALL_DAYS() },
      { _id: 'staff-bala', name: 'Bala', isActive: true, services: ['svc-haircut', 'svc-shave'], holidays: [], availability: ALL_DAYS() },
    ],
    settings: { tokenPrefix: 'T-', queueMergePolicy: 'token_order', timezone: 'Asia/Kolkata' },
    queueSettings: { tokenPrefix: 'Q', maxDailyTokens: 100, maxQueuePerCustomer: 1, isPaused: false },
    appointmentSettings: { gracePeriodMin: 10 },
    save: async function save() { return this; },
    ...overrides,
  };
}
const entry = (id, tokenNumber, extra = {}) => ({
  _id: id, business: 'biz1', tokenNumber, status: 'waiting',
  createdAt: new Date(Date.now() - (100 - tokenNumber) * 60000),
  ...extra,
});

test('ordering: token_order strict; serving stays ahead of waiting', () => {
  const rows = [
    entry('w2', 2), entry('w1', 1),
    entry('s1', 5, { status: 'in_service' }), entry('c1', 4, { status: 'called' }),
    entry('d1', 3, { status: 'completed' }),
  ];
  assert.deepEqual(orderQueue(rows, 'token_order').map((e) => e._id), ['s1', 'c1', 'w1', 'w2', 'd1']);
});

test('ordering: appointment_priority interleaves by slot-grace vs walk-in arrival; late queues from arrival', () => {
  const today = istDateKey();
  const slot = appointmentDateTimeIST(today, '12:00');
  const appt = entry('appt', 3, {
    appointmentDate: today, appointmentTimeSlot: '12:00',
    createdAt: new Date(slot.getTime() - 15 * 60000), // checked in 11:45
  });
  const earlyWalkIn = entry('walk-early', 1, { createdAt: new Date(slot.getTime() - 20 * 60000) });
  const lateWalkIn = entry('walk-late', 2, { createdAt: new Date(slot.getTime() - 5 * 60000) });
  // Effective: early walk-in 11:40, appointment 11:50 (slot-grace), walk-in 11:55.
  assert.deepEqual(
    orderWaiting([lateWalkIn, appt, earlyWalkIn], 'appointment_priority', { gracePeriodMin: 10 }).map((e) => e._id),
    ['walk-early', 'appt', 'walk-late']
  );
  // Late appointment (arrives 12:30) does not jump a walk-in waiting since 12:10.
  const lateAppt = entry('appt-late', 4, {
    appointmentDate: today, appointmentTimeSlot: '12:00',
    createdAt: new Date(slot.getTime() + 30 * 60000),
  });
  const waitingWalkIn = entry('walk-waiting', 5, { createdAt: new Date(slot.getTime() + 10 * 60000) });
  assert.deepEqual(
    orderWaiting([lateAppt, waitingWalkIn], 'appointment_priority', { gracePeriodMin: 10 }).map((e) => e._id),
    ['walk-waiting', 'appt-late']
  );
});

test('ordering: barber_fairness round-robins barbers, free barber first', () => {
  const rows = [
    entry('a1', 1, { staffId: 'staff-arun' }), entry('a2', 2, { staffId: 'staff-arun' }),
    entry('a3', 3, { staffId: 'staff-arun' }),
    entry('b1', 4, { staffId: 'staff-bala' }), entry('b2', 5, { staffId: 'staff-bala' }),
    entry('serving', 6, { staffId: 'staff-arun', status: 'in_service' }),
  ];
  // Bala is free, Arun busy: Bala's customers interleave first.
  assert.deepEqual(
    orderWaiting(rows.filter((e) => e.status === 'waiting'), 'barber_fairness', { contextEntries: rows }).map((e) => e._id),
    ['b1', 'a1', 'b2', 'a2', 'a3']
  );
  // Per-barber view degenerates to token order.
  assert.deepEqual(
    orderWaiting(rows.filter((e) => e.staffId === 'staff-arun' && e.status === 'waiting'), 'barber_fairness').map((e) => e._id),
    ['a1', 'a2', 'a3']
  );
});

function fakeQueueModel(rows) {
  return {
    find: () => chain(rows),
    // Atomic in the fake exactly as in MongoDB: check-and-set with no await
    // between, so concurrent claims cannot both win the same entry.
    findOneAndUpdate: async (filter, update) => {
      const row = rows.find((r) => String(r._id) === String(filter._id)
        && r.status === filter.status);
      if (!row) return null;
      Object.assign(row, update.$set);
      return row;
    },
  };
}

test('call-next atomic claim: concurrent claims never return the same customer', async () => {
  const business = salon();
  const rows = [entry('q1', 1), entry('q2', 2), entry('q3', 3)];
  const model = fakeQueueModel(rows);
  const [first, second] = await Promise.all([
    claimNextQueueEntry({ business, QueueModel: model }),
    claimNextQueueEntry({ business, QueueModel: model }),
  ]);
  assert.ok(first && second);
  assert.notEqual(first._id, second._id);
  assert.deepEqual([first._id, second._id].sort(), ['q1', 'q2']);
  assert.equal(rows.filter((r) => r.status === 'called').length, 2);
});

test('call-next: barber claims only own queue; owner claims salon-wide by policy', async () => {
  const business = salon();
  business.settings.queueMergePolicy = 'barber_fairness';
  const rows = [
    entry('a1', 1, { staffId: 'staff-arun' }),
    entry('b1', 2, { staffId: 'staff-bala' }),
    entry('b2', 3, { staffId: 'staff-bala' }),
  ];
  const model = fakeQueueModel(rows);
  const barberClaim = await claimNextQueueEntry({ business, staffId: 'staff-bala', QueueModel: model });
  assert.equal(barberClaim._id, 'b1'); // own queue only, token order within
  const ownerClaim = await claimNextQueueEntry({ business, QueueModel: model });
  assert.equal(ownerClaim._id, 'a1'); // Arun free + earliest token group
});

test('queue settings gate: pause, daily cap, per-customer cap', async () => {
  const counts = { daily: 0, active: 0 };
  const model = {
    countDocuments: async (q) => (q.status ? counts.active : counts.daily),
  };
  let business = salon();
  business.queueSettings.isPaused = true;
  let gate = await checkQueueEntryAllowed({ business, identity: { user: 'u1' }, QueueModel: model });
  assert.equal(gate.ok, false);
  assert.equal(gate.status, 423);

  business = salon();
  counts.daily = 100;
  gate = await checkQueueEntryAllowed({ business, identity: { user: 'u1' }, QueueModel: model });
  assert.equal(gate.ok, false);
  assert.match(gate.message, /token limit/);
  // Requeue skips the daily cap (token already issued).
  counts.active = 0;
  gate = await checkQueueEntryAllowed({ business, identity: { user: 'u1' }, QueueModel: model, skipDailyCap: true });
  assert.equal(gate.ok, true);

  counts.daily = 5;
  counts.active = 1;
  gate = await checkQueueEntryAllowed({ business, identity: { phone: '+91 98765 43210' }, QueueModel: model });
  assert.equal(gate.ok, false);
  assert.match(gate.message, /already have an active token/);
  counts.active = 0;
  gate = await checkQueueEntryAllowed({ business, identity: { phone: '9876543210' }, QueueModel: model });
  assert.equal(gate.ok, true);
});

test('customer profile find-or-create by normalised phone; repeat walk-in links same profile', async () => {
  const profiles = [];
  const model = {
    findOne: async (q) => profiles.find((pr) => pr.business === q.business
      && (Array.isArray(q.phone?.$in) ? q.phone.$in.includes(pr.phone) : pr.phone === q.phone)) || null,
    create: async (doc) => {
      const pr = { _id: `p${profiles.length + 1}`, ...doc, save: async () => pr };
      profiles.push(pr);
      return pr;
    },
  };
  const first = await findOrCreateCustomerProfile({
    businessId: 'biz1', name: 'Ravi', phone: '+91 98765 43210', CustomerProfileModel: model,
  });
  const second = await findOrCreateCustomerProfile({
    businessId: 'biz1', name: 'Ravi K', phone: '09876543210', CustomerProfileModel: model,
  });
  assert.equal(first._id, second._id);
  assert.equal(first.phone, '9876543210');
  assert.equal(profiles.length, 1);
  assert.equal(await findOrCreateCustomerProfile({ businessId: 'biz1', name: 'No Phone', phone: '', CustomerProfileModel: model }), null);
  assert.equal(normalizePhone('12345'), '');
});

test('token label + WhatsApp share link', () => {
  const business = salon();
  assert.equal(tokenLabel(business, 12), 'T-12');
  const link = whatsappTokenLink({
    phone: '+91 98765 43210', businessName: 'Test Salon', label: 'T-12', serviceName: 'Haircut', staffName: 'Arun',
  });
  assert.ok(link.startsWith('https://wa.me/919876543210?text='));
  assert.ok(decodeURIComponent(link).includes('T-12'));
  assert.equal(whatsappTokenLink({ phone: '', label: 'T-1' }), null);
});

test('ETA uses actual durations (service average wins over snapshot)', () => {
  const actuals = averageActualDurations([
    { serviceId: 'svc-haircut', staffId: 'staff-arun', actualDurationMin: 20 },
    { serviceId: 'svc-haircut', staffId: 'staff-bala', actualDurationMin: 40 },
    { serviceId: 'svc-shave', staffId: 'staff-bala', actualDurationMin: 10 },
    { serviceId: 'svc-shave', staffId: 'staff-bala', actualDurationMin: null },
  ]);
  assert.equal(actuals.byService.get('svc-haircut'), 30);
  assert.equal(expectedDurationFor(
    { serviceId: 'svc-haircut', staffId: 'staff-arun', durationSnapshot: 45 }, salon(), actuals
  ), 30);
  assert.equal(expectedDurationFor(
    { serviceId: 'unknown', staffId: 'staff-bala', durationSnapshot: 45 }, salon(), actuals
  ), 25); // barber average (40+10)/2
  assert.equal(expectedDurationFor(
    { serviceId: 'unknown', staffId: 'unknown', durationSnapshot: 45 }, salon(), actuals
  ), 45); // snapshot fallback
});

function stubTokenIssuance(created) {
  let seq = 0;
  Counter.findOne = async () => ({ seq });
  Counter.create = async () => ({ seq });
  Counter.findOneAndUpdate = async () => ({ seq: ++seq });
  Queue.create = async (doc) => {
    const q = { _id: `q${created.length + 1}`, createdAt: new Date(), ...doc };
    created.push(q);
    return q;
  };
}

test('walk-in v2: profile link, snapshots, barber validation, any-barber, legacy name-only', async () => {
  const business = salon();
  Business.findOne = async () => business;
  const created = [];
  stubTokenIssuance(created);
  const profiles = [];
  CustomerProfile.findOne = async (q) => profiles.find((pr) =>
    (Array.isArray(q.phone?.$in) ? q.phone.$in.includes(pr.phone) : pr.phone === q.phone)) || null;
  CustomerProfile.create = async (doc) => {
    const pr = { _id: `p${profiles.length + 1}`, ...doc, save: async () => pr };
    profiles.push(pr);
    return pr;
  };
  Queue.countDocuments = async (q) => (q.status
    ? created.filter((c) => ['waiting', 'called', 'in_service'].includes(c.status)
      && (!q.$or || q.$or.some((cond) => (cond.phone && cond.phone.$in.includes(c.phone))
        || (cond.customerProfile && String(cond.customerProfile) === String(c.customerProfile))))).length
    : created.length);
  Queue.find = () => ({ select: async () => created.filter((c) => c.status === 'waiting') });
  const ownerReq = (body) => ({ user: { _id: 'owner1', role: 'business' }, body, params: {} });

  // Unqualified barber (Arun does not offer Shave) rejected.
  let res = fakeRes();
  await businessController.addWalkIn(ownerReq({ name: 'X', serviceId: 'svc-shave', staffId: 'staff-arun' }), res, (e) => { throw e; });
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /does not offer/);

  // Full v2 walk-in.
  res = fakeRes();
  await businessController.addWalkIn(ownerReq({
    name: 'Ravi', phone: '+91 98765 43210', serviceId: 'svc-haircut', staffId: 'staff-arun',
  }), res, (e) => { throw e; });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.queue.tokenLabel, 'T-1');
  assert.equal(res.body.queue.phone, '9876543210');
  assert.equal(res.body.queue.customerProfile, 'p1');
  assert.equal(res.body.queue.serviceName, 'Haircut');
  assert.equal(res.body.queue.priceSnapshotPaise, 15000);
  assert.equal(res.body.queue.staffName, 'Arun');
  assert.ok(res.body.queue.whatsappLink.includes('wa.me/919876543210'));

  // Same phone again while active: per-customer cap blocks duplicate.
  res = fakeRes();
  await businessController.addWalkIn(ownerReq({ name: 'Ravi', phone: '9876543210', serviceId: 'svc-haircut' }), res, (e) => { throw e; });
  assert.equal(res.statusCode, 409);

  // Any-barber picks least-loaded qualified (Bala has empty queue).
  res = fakeRes();
  await businessController.addWalkIn(ownerReq({ name: 'Kumar', serviceId: 'svc-haircut', staffId: 'any', price: 120 }), res, (e) => { throw e; });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.queue.staffName, 'Bala');
  assert.equal(res.body.queue.priceSnapshotPaise, 12000); // price override

  // Legacy name-only still works, no profile invented.
  res = fakeRes();
  await businessController.addWalkIn(ownerReq({ name: 'Legacy' }), res, (e) => { throw e; });
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.queue.customerProfile, null);
  assert.equal(res.body.queue.staffId, null);

  // Paused queue blocks walk-ins server-side.
  business.queueSettings.isPaused = true;
  res = fakeRes();
  await businessController.addWalkIn(ownerReq({ name: 'Paused' }), res, (e) => { throw e; });
  assert.equal(res.statusCode, 423);
  business.queueSettings.isPaused = false;
});

test('service tracking: start -> in_service -> complete records actual duration; invalid transitions rejected', async () => {
  const business = salon();
  const profileDoc = { _id: 'p1', visitCount: 0, save: async function save() { return this; } };
  CustomerProfile.findById = async () => profileDoc;
  Bill.find = () => chain([]);
  Appointment.find = () => chain([]);
  const queueDoc = {
    _id: 'q1', business: 'biz1', status: 'called', tokenNumber: 3, user: null,
    appointment: null, customerProfile: 'p1', calledAt: new Date(Date.now() - 5 * 60000),
    save: async function save() { return this; },
  };
  Queue.find = () => chain([queueDoc]);
  const req = (body = {}) => ({
    user: { _id: 'owner1', role: 'business' }, business, queueEntry: queueDoc, params: { id: 'q1' }, body,
  });

  let res = fakeRes();
  await businessController.startService(req(), res, (e) => { throw e; });
  assert.equal(queueDoc.status, 'in_service');
  assert.ok(queueDoc.startedAt instanceof Date);
  queueDoc.startedAt = new Date(Date.now() - 30 * 60000); // simulate 30-min service

  res = fakeRes();
  await businessController.completeAppointment(req({ paid: true, method: 'cash' }), res, (e) => { throw e; });
  assert.equal(queueDoc.status, 'completed');
  assert.equal(queueDoc.actualDurationMin, 30);
  assert.equal(queueDoc.bill, undefined); // no bill created in Phase 3
  assert.equal(profileDoc.visitCount, 1); // Phase 5 recompute, not increment

  // Invalid transitions.
  for (const [handler, status] of [
    [businessController.startService, 'completed'],
    [businessController.completeAppointment, 'skipped'],
    [businessController.requeueCustomer, 'waiting'],
    [businessController.markQueueNoShow, 'in_service'],
    [businessController.skipCustomer, 'in_service'],
  ]) {
    queueDoc.status = status;
    res = fakeRes();
    await handler(req(), res, (e) => { throw e; });
    assert.equal(res.statusCode, 400, `${handler.name} from ${status}`);
  }
});

test('skip -> requeue and queue no-show transitions with profile count', async () => {
  const business = salon();
  Queue.countDocuments = async () => 0;
  const profileDoc = { _id: 'p1', noShowCount: 0, save: async function save() { return this; } };
  CustomerProfile.findById = async () => profileDoc;
  Bill.find = () => chain([]);
  Appointment.find = () => chain([]);
  const apptUpdates = [];
  Appointment.findByIdAndUpdate = async (id, update) => { apptUpdates.push(update); };
  const queueDoc = {
    _id: 'q1', business: 'biz1', status: 'waiting', tokenNumber: 2, user: null,
    appointment: 'appt1', customerProfile: 'p1', phone: '9876543210', requeueCount: 0,
    save: async function save() { return this; },
  };
  Queue.find = () => chain([queueDoc]);
  const req = () => ({
    user: { _id: 'owner1', role: 'business' }, business, queueEntry: queueDoc, params: { id: 'q1' }, body: {},
  });

  let res = fakeRes();
  await businessController.skipCustomer(req(), res, (e) => { throw e; });
  assert.equal(queueDoc.status, 'skipped');
  assert.ok(queueDoc.skippedAt instanceof Date);

  res = fakeRes();
  await businessController.requeueCustomer(req(), res, (e) => { throw e; });
  assert.equal(queueDoc.status, 'waiting');
  assert.equal(queueDoc.requeueCount, 1);
  assert.equal(queueDoc.skippedAt, null);

  res = fakeRes();
  await businessController.markQueueNoShow(req(), res, (e) => { throw e; });
  assert.equal(queueDoc.status, 'no_show');
  assert.ok(queueDoc.noShowAt instanceof Date);
  assert.equal(profileDoc.noShowCount, 1); // Phase 5 recompute
  assert.ok(apptUpdates.some((u) => u.status === 'no_show'));
});

test('late check-in calculation uses grace period', () => {
  const business = salon();
  const appt = { date: '2027-01-01', timeSlot: '12:00' };
  const slot = appointmentDateTimeIST('2027-01-01', '12:00');
  assert.deepEqual(
    businessController.__test.lateInfo(appt, business, new Date(slot.getTime() + 5 * 60000)),
    { late: false, lateByMin: 0 }
  );
  assert.deepEqual(
    businessController.__test.lateInfo(appt, business, new Date(slot.getTime() + 40 * 60000)),
    { late: true, lateByMin: 30 }
  );
});

test('call-next controller: paused blocks; barber claims own queue only', async () => {
  const business = salon();
  business.queueSettings.isPaused = true;
  let res = fakeRes();
  await businessController.callNext(
    { user: { _id: 'owner1', role: 'business' }, business, body: {}, params: {} },
    res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 423);
  business.queueSettings.isPaused = false;

  const rows = [
    entry('a1', 1, { staffId: 'staff-arun', user: null }),
    entry('b1', 2, { staffId: 'staff-bala', user: null }),
  ];
  Queue.find = () => chain(rows);
  Queue.findOneAndUpdate = async (filter, update) => {
    const row = rows.find((r) => String(r._id) === String(filter._id) && r.status === filter.status);
    if (!row) return null;
    Object.assign(row, update.$set);
    return row;
  };
  Queue.findById = (id) => ({ populate: async () => rows.find((r) => r._id === id) || null });
  Queue.countDocuments = async () => 0;

  res = fakeRes();
  await businessController.callNext(
    { user: { _id: 'u-bala', role: 'staff', staffId: 'staff-bala' }, business, body: {}, params: {} },
    res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.queue._id, 'b1');
  assert.equal(res.body.queue.tokenLabel, 'T-2');
  assert.equal(rows[0].status, 'waiting'); // Arun's customer untouched
});

test('queue settings validation ranges', () => {
  const { validateQueueSettingsPayload } = businessController.__test;
  assert.equal(validateQueueSettingsPayload({ maxDailyTokens: -1 }).error !== undefined, true);
  assert.equal(validateQueueSettingsPayload({ maxQueuePerCustomer: 99 }).error !== undefined, true);
  assert.equal(validateQueueSettingsPayload({ tokenPrefix: 'T-!' }).error !== undefined, true);
  const ok = validateQueueSettingsPayload({ maxDailyTokens: 50, isPaused: true });
  assert.equal(ok.value.maxDailyTokens, 50);
  assert.equal(ok.value.isPaused, true);
  assert.ok(ok.value.pausedAt instanceof Date);
});

test('schema: in_service/no_show statuses and Phase 3 fields exist', () => {
  assert.ok(Queue.schema.path('status').enumValues.includes('in_service'));
  assert.ok(Queue.schema.path('status').enumValues.includes('no_show'));
  for (const field of ['actualDurationMin', 'skippedAt', 'noShowAt', 'requeueCount', 'appointmentDate', 'appointmentTimeSlot']) {
    assert.ok(Queue.schema.paths[field], `Queue.${field} missing`);
  }
  assert.ok(Appointment.schema.path('status').enumValues.includes('no_show'));
  assert.ok(Business.schema.paths['queueSettings.isPaused']);
});
