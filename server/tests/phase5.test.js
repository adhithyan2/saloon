/**
 * Phase 5 acceptance tests: customer directory/search/pagination, profile
 * aggregates matching bills (refund/void, idempotent), walk-in↔registered
 * merge/link by phone, once-per-visit reviews + rating maintenance,
 * permission matrix. No live MongoDB: in-memory fakes.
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

const CustomerProfile = require('../models/CustomerProfile');
const Queue = require('../models/Queue');
const Appointment = require('../models/Appointment');
const Bill = require('../models/Bill');
const Review = require('../models/Review');
const Business = require('../models/Business');
const {
  computeAggregates, recomputeProfile, mergeProfiles,
  linkProfileToRegisteredUser, computeRating, submitReview,
} = require('../services/customerService');
const profileController = require('../controllers/customerProfileController');
const { requireOwner } = require('../middleware/auth');

function fakeRes() {
  return {
    statusCode: 200, body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}
function chain(rows) {
  const q = {
    sort: (spec) => {
      const [key, dir] = Object.entries(spec)[0];
      rows = [...rows].sort((a, b) => {
        const av = a[key] instanceof Date ? a[key].getTime() : (a[key] ?? 0);
        const bv = b[key] instanceof Date ? b[key].getTime() : (b[key] ?? 0);
        return (av < bv ? -1 : av > bv ? 1 : 0) * dir;
      });
      return q;
    },
    skip: (n) => { rows = rows.slice(n); return q; },
    limit: (n) => { rows = rows.slice(0, n); return q; },
    populate: () => q, lean: () => q, select: () => q,
    then: (resolve, reject) => Promise.resolve(rows).then(resolve, reject),
  };
  return q;
}
const doc = (d) => ({ ...d, save: async function save() { return this; } });
const matches = (row, filter = {}) => Object.entries(filter).every(([key, cond]) => {
  if (key === '$or') return cond.some((c) => matches(row, c));
  const val = key.split('.').reduce((o, k) => o?.[k], row);
  if (cond && typeof cond === 'object' && !(cond instanceof Date) && !(cond instanceof RegExp)) {
    if ('$in' in cond) return cond.$in.map(String).includes(String(val));
    if ('$regex' in cond) return new RegExp(cond.$regex, cond.$options || '').test(String(val ?? ''));
    if ('$ne' in cond) return String(val ?? '') !== String(cond.$ne ?? '');
    return true;
  }
  if (cond instanceof RegExp) return cond.test(String(val ?? ''));
  return String(val ?? '') === String(cond ?? '');
});
function fakeModel(rows) {
  return {
    rows,
    find: (filter) => chain(rows.filter((r) => matches(r, filter))),
    findOne: async (filter) => rows.find((r) => matches(r, filter)) || null,
    findById: async (id) => rows.find((r) => String(r._id) === String(id)) || null,
    countDocuments: async (filter) => rows.filter((r) => matches(r, filter)).length,
    create: async (d) => { const row = doc({ _id: `new${rows.length + 1}`, createdAt: new Date(), ...d }); rows.push(row); return row; },
    updateMany: async (filter, update) => {
      let n = 0;
      rows.filter((r) => matches(r, filter)).forEach((r) => {
        Object.entries(update.$set || {}).forEach(([k, v]) => {
          const parts = k.split('.');
          let target = r;
          parts.slice(0, -1).forEach((part) => { target[part] = target[part] || {}; target = target[part]; });
          target[parts.at(-1)] = v;
        });
        n += 1;
      });
      return { modifiedCount: n };
    },
    findByIdAndDelete: async (id) => {
      const i = rows.findIndex((r) => String(r._id) === String(id));
      return i >= 0 ? rows.splice(i, 1)[0] : null;
    },
  };
}

test('aggregates: totals match bills incl. refund, void, standalone, no-show', () => {
  const agg = computeAggregates({
    queueEntries: [
      { _id: 'q1', status: 'completed', completedAt: new Date('2027-01-01T10:00:00Z'), appointment: 'a1' },
      { _id: 'q2', status: 'completed', completedAt: new Date('2027-01-03T10:00:00Z') },
      { _id: 'q3', status: 'no_show', appointment: 'a2' },
      { _id: 'q4', status: 'waiting' },
    ],
    bills: [
      // haircut 150 + advance 50 adjusted, amountPaid net of 20 refund = 130
      { _id: 'b1', status: 'paid', queue: 'q1', advanceAdjustedPaise: 5000, amountPaidPaise: 8000 },
      { _id: 'b2', status: 'partial', queue: 'q2', advanceAdjustedPaise: 0, amountPaidPaise: 10000 },
      { _id: 'b3', status: 'void', queue: 'q2', advanceAdjustedPaise: 0, amountPaidPaise: 99900 },
      { _id: 'b4', status: 'paid', queue: null, advanceAdjustedPaise: 0, amountPaidPaise: 29900, createdAt: new Date('2027-01-04T10:00:00Z') },
    ],
    appointments: [
      { _id: 'a1', status: 'completed' },
      { _id: 'a2', status: 'no_show' }, // has queue entry: counted once
      { _id: 'a3', status: 'no_show' }, // appointment-only no-show
    ],
  });
  assert.equal(agg.visitCount, 3); // 2 queue visits + 1 standalone bill
  assert.equal(agg.totalSpendPaise, 13000 + 10000 + 29900);
  assert.equal(agg.lastVisitAt.toISOString(), '2027-01-04T10:00:00.000Z');
  assert.equal(agg.noShowCount, 2);
});

test('recompute is idempotent: completing twice does not double-count', async () => {
  const profile = doc({ _id: 'p1', business: 'biz1', name: 'Ravi', phone: '9876543210', visitCount: 99, totalSpendPaise: 99 });
  const models = {
    CustomerProfileModel: fakeModel([profile]),
    QueueModel: fakeModel([doc({ _id: 'q1', customerProfile: 'p1', status: 'completed', completedAt: new Date() })]),
    BillModel: fakeModel([doc({ _id: 'b1', customer: { profile: 'p1' }, status: 'paid', queue: 'q1', advanceAdjustedPaise: 0, amountPaidPaise: 15000 })]),
    AppointmentModel: fakeModel([]),
  };
  await recomputeProfile('p1', models);
  assert.equal(profile.visitCount, 1);
  assert.equal(profile.totalSpendPaise, 15000);
  await recomputeProfile('p1', models);
  assert.equal(profile.visitCount, 1);
  assert.equal(profile.totalSpendPaise, 15000);
});

test('merge: history repointed, notes/tags combined, cross-business rejected', async () => {
  const target = doc({ _id: 'p1', business: 'biz1', name: 'Ravi', phone: '9876543210', notes: 'VIP', tags: ['regular'] });
  const source = doc({ _id: 'p2', business: 'biz1', name: 'Ravi K', phone: '', notes: 'prefers Arun', preferences: 'fade', tags: ['vip'], user: 'u1' });
  const queues = [doc({ _id: 'q1', customerProfile: 'p2', status: 'completed', completedAt: new Date() })];
  const bills = [doc({ _id: 'b1', customer: { profile: 'p2' }, status: 'paid', queue: 'q1', advanceAdjustedPaise: 0, amountPaidPaise: 15000 })];
  const models = {
    CustomerProfileModel: fakeModel([target, source]),
    QueueModel: fakeModel(queues),
    BillModel: fakeModel(bills),
    AppointmentModel: fakeModel([]),
    PaymentModel: fakeModel([doc({ _id: 'pay1', customerProfile: 'p2' })]),
  };
  const merged = await mergeProfiles({ businessId: 'biz1', sourceId: 'p2', targetId: 'p1', models });
  assert.equal(queues[0].customerProfile, 'p1');
  assert.equal(bills[0].customer.profile, 'p1');
  assert.equal(models.PaymentModel.rows[0].customerProfile, 'p1');
  assert.equal(merged.user, 'u1');
  assert.match(merged.notes, /VIP/);
  assert.match(merged.notes, /prefers Arun/);
  assert.deepEqual(merged.tags.sort(), ['regular', 'vip']);
  assert.equal(merged.visitCount, 1);
  assert.equal(merged.totalSpendPaise, 15000);
  assert.equal(models.CustomerProfileModel.rows.length, 1);

  const other = doc({ _id: 'p9', business: 'biz2', name: 'Other' });
  models.CustomerProfileModel.rows.push(other);
  await assert.rejects(
    mergeProfiles({ businessId: 'biz1', sourceId: 'p9', targetId: 'p1', models }),
    (e) => e.status === 403
  );
});

test('link by phone: registered user linked; duplicate profile merged in', async () => {
  const profile = doc({ _id: 'p1', business: 'biz1', name: 'Ravi', phone: '9876543210', user: null });
  const other = doc({ _id: 'p2', business: 'biz1', name: 'Ravi', phone: '', user: 'u1' });
  const models = {
    CustomerProfileModel: fakeModel([profile, other]),
    UserModel: fakeModel([doc({ _id: 'u1', phone: '+919876543210', role: 'customer' })]),
    QueueModel: fakeModel([doc({ _id: 'q1', customerProfile: 'p2', status: 'completed', completedAt: new Date() })]),
    BillModel: fakeModel([]),
    AppointmentModel: fakeModel([]),
    PaymentModel: fakeModel([]),
  };
  const linked = await linkProfileToRegisteredUser(profile, models);
  assert.equal(linked.user, 'u1');
  assert.equal(linked.visitCount, 1); // history from merged duplicate kept
  assert.equal(models.CustomerProfileModel.rows.length, 1);
});

test('review: once per completed visit, own visit only, rating maintained', async () => {
  const business = doc({ _id: 'biz1', name: 'Salon', rating: 0, reviewCount: 0 });
  const reviews = [];
  const models = {
    ReviewModel: fakeModel(reviews),
    QueueModel: fakeModel([
      doc({ _id: 'q1', user: 'u1', business: 'biz1', status: 'completed', staffId: 's1', staffName: 'Arun', bill: 'b1' }),
      doc({ _id: 'q2', user: 'u1', business: 'biz1', status: 'waiting' }),
      doc({ _id: 'q3', user: 'u2', business: 'biz1', status: 'completed' }),
    ]),
    AppointmentModel: fakeModel([]),
    BusinessModel: fakeModel([business]),
  };
  const user = { _id: 'u1', role: 'customer' };
  const review = await submitReview({ user, queueId: 'q1', rating: 5, comment: 'Great fade', models });
  assert.equal(review.visitKey, 'queue:q1');
  assert.equal(review.barberName, 'Arun');
  assert.equal(business.rating, 5);
  assert.equal(business.reviewCount, 1);

  await assert.rejects(submitReview({ user, queueId: 'q1', rating: 4, models }), (e) => e.status === 409);
  await assert.rejects(submitReview({ user, queueId: 'q2', rating: 4, models }), (e) => e.status === 409);
  await assert.rejects(submitReview({ user, queueId: 'q3', rating: 4, models }), (e) => e.status === 403);
  await assert.rejects(submitReview({ user, queueId: 'q1', rating: 9, models }), (e) => e.status === 400);

  // Hidden reviews drop out of the public average.
  reviews[0].isHidden = true;
  assert.deepEqual(computeRating(reviews), { rating: 0, reviewCount: 0 });
  reviews.push(doc({ _id: 'r2', business: 'biz1', rating: 4, isHidden: false }));
  reviews[0].isHidden = false;
  assert.deepEqual(computeRating(reviews), { rating: 4.5, reviewCount: 2 });
});

test('directory: search by phone/name, sort, pagination; duplicate phone 409', async () => {
  const rows = [
    doc({ _id: 'p1', business: 'biz1', name: 'Ravi Kumar', phone: '9876543210', visitCount: 5, totalSpendPaise: 75000, lastVisitAt: new Date('2027-01-03') }),
    doc({ _id: 'p2', business: 'biz1', name: 'Ramesh', phone: '9000011111', visitCount: 2, totalSpendPaise: 20000, lastVisitAt: new Date('2027-01-02') }),
    doc({ _id: 'p3', business: 'biz1', name: 'Anitha', phone: '9888877777', visitCount: 9, totalSpendPaise: 120000, lastVisitAt: new Date('2027-01-01') }),
    doc({ _id: 'p4', business: 'biz2', name: 'Ravi Other', phone: '9876543210', visitCount: 1 }),
  ];
  const fake = fakeModel(rows);
  CustomerProfile.find = fake.find;
  CustomerProfile.countDocuments = fake.countDocuments;
  CustomerProfile.findOne = fake.findOne;
  const req = (query) => ({ user: { _id: 'owner1', role: 'business' }, business: { _id: 'biz1' }, query, body: {}, params: {} });

  let res = fakeRes();
  await profileController.listCustomers(req({ search: '98765' }), res, (e) => { throw e; });
  assert.equal(res.body.total, 1);
  assert.equal(res.body.customers[0].name, 'Ravi Kumar');

  res = fakeRes();
  await profileController.listCustomers(req({ search: 'ravi' }), res, (e) => { throw e; });
  assert.equal(res.body.total, 1); // other business excluded

  res = fakeRes();
  await profileController.listCustomers(req({ sort: 'spend', page: '1', limit: '2' }), res, (e) => { throw e; });
  assert.deepEqual(res.body.customers.map((c) => c._id), ['p3', 'p1']);
  assert.equal(res.body.totalPages, 2);
  res = fakeRes();
  await profileController.listCustomers(req({ sort: 'spend', page: '2', limit: '2' }), res, (e) => { throw e; });
  assert.deepEqual(res.body.customers.map((c) => c._id), ['p2']);

  res = fakeRes();
  await profileController.createCustomer(
    { ...req({}), body: { name: 'Duplicate', phone: '+91 98765 43210' } }, res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 409);
  assert.equal(res.body.customer._id, 'p1');
});

test('lookup hint recognises repeat walk-in; cross-business profile 403; barber directory denied', async () => {
  const profile = doc({
    _id: 'p1', business: 'biz1', name: 'Ravi', phone: '9876543210',
    visitCount: 4, lastVisitAt: new Date('2027-01-02'), preferences: 'Skin fade',
  });
  CustomerProfile.findOne = async (filter) => (matches(profile, filter) ? profile : null);
  CustomerProfile.findById = async () => profile;
  Queue.findOne = () => ({ sort: async () => doc({ _id: 'q1', serviceName: 'Haircut', staffName: 'Arun', status: 'completed' }) });

  let res = fakeRes();
  await profileController.lookupCustomer(
    { user: { _id: 'barber1', role: 'staff' }, business: { _id: 'biz1' }, query: { phone: '9876543210' } },
    res, (e) => { throw e; }
  );
  assert.equal(res.body.customer.visitCount, 4);
  assert.equal(res.body.customer.lastService, 'Haircut');
  assert.equal(res.body.customer.preferences, 'Skin fade');

  res = fakeRes();
  await profileController.getCustomer(
    { user: { _id: 'owner2', role: 'business' }, business: { _id: 'biz2' }, params: { id: 'p1' }, query: {} },
    res, (e) => { throw e; }
  );
  assert.equal(res.statusCode, 403);

  // Directory routes sit behind requireOwner: barber is denied.
  res = fakeRes();
  let nextCalled = false;
  requireOwner({ user: { role: 'staff' } }, res, () => { nextCalled = true; });
  assert.equal(res.statusCode, 403);
  assert.equal(nextCalled, false);
});

test('schema: review visitKey unique partial index; business reviewCount', () => {
  const indexes = Review.schema.indexes();
  assert.ok(indexes.some(([keys, opts]) => keys.visitKey === 1 && opts.unique && opts.partialFilterExpression));
  assert.ok(Business.schema.path('reviewCount'));
  assert.ok(Review.schema.path('reply.text'));
  assert.ok(Review.schema.path('isHidden'));
});
