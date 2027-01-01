/**
 * Phase 1 acceptance tests (salon data foundation). No live MongoDB is
 * available in this environment, so models are validated in-process
 * (Mongoose validation + declared indexes) and seed/migration logic runs
 * against production-shaped fixture documents. Phase 0 tests cover the
 * booking/queue regression paths. Run: npm test
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');

const { rupeesToPaise, paiseToRupees } = require('../utils/money');
const Business = require('../models/Business');
const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const Bill = require('../models/Bill');
const Payment = require('../models/Payment');
const Expense = require('../models/Expense');
const Product = require('../models/Product');
const StockMovement = require('../models/StockMovement');
const CustomerProfile = require('../models/CustomerProfile');
const { snapshotFromService, queueSnapshotFromAppointment } = require('../services/snapshotService');
const seed = require('../scripts/seed-salon');
const migration = require('../scripts/migrate-phase1');

const oid = () => new mongoose.Types.ObjectId();
const indexKeys = (Model) => Model.schema.indexes().map(([keys, opts]) => ({ keys, opts }));

test('money: rupees<->paise conversion, integer paise only', () => {
  assert.equal(rupeesToPaise(150), 15000);
  assert.equal(rupeesToPaise(99.5), 9950);
  assert.equal(rupeesToPaise('abc'), 0);
  assert.equal(paiseToRupees(15000), 150);
});

test('new models validate: business scoping, enums, paise integers', async () => {
  const business = oid();
  await new Bill({ business, invoiceNo: 'INV-1', totalPaise: 15000 }).validate();
  await assert.rejects(new Bill({ invoiceNo: 'INV-1' }).validate(), /business/);
  await assert.rejects(new Bill({ business, invoiceNo: 'INV-1', totalPaise: -1 }).validate());
  await assert.rejects(new Bill({ business, invoiceNo: 'INV-1', totalPaise: 10.5 }).validate());
  await assert.rejects(new Bill({ business, invoiceNo: 'INV-1', status: 'bogus' }).validate());
  await new Payment({ business, kind: 'advance', method: 'upi', amountPaise: 5000 }).validate();
  await assert.rejects(new Payment({ business, kind: 'gift', method: 'upi', amountPaise: 1 }).validate());
  await new Expense({ business, category: 'rent', amountPaise: 100000 }).validate();
  await new Product({ business, name: 'Hair gel', salePricePaise: 29900, stockQty: 5 }).validate();
  await assert.rejects(new StockMovement({ business, product: oid(), type: 'sale', qtyDelta: 0 }).validate());
  await new StockMovement({ business, product: oid(), type: 'sale', qtyDelta: -1 }).validate();
  await new CustomerProfile({ business, name: 'Walk-in', phone: '' }).validate();
});

test('unique indexes declared: invoice, customer phone, product sku', () => {
  const billIdx = indexKeys(Bill).find((i) => i.keys.invoiceNo === 1);
  assert.deepEqual(billIdx.keys, { business: 1, invoiceNo: 1 });
  assert.equal(billIdx.opts.unique, true);
  const phoneIdx = indexKeys(CustomerProfile).find((i) => i.keys.phone === 1);
  assert.equal(phoneIdx.opts.unique, true);
  assert.ok(phoneIdx.opts.partialFilterExpression, 'phone unique only when present');
  const skuIdx = indexKeys(Product).find((i) => i.keys.sku === 1);
  assert.equal(skuIdx.opts.unique, true);
  assert.ok(skuIdx.opts.partialFilterExpression, 'sku unique only when present');
  for (const Model of [Bill, Payment, Expense, Product, StockMovement, CustomerProfile]) {
    assert.ok(Model.schema.path('business'), `${Model.modelName} is business-scoped`);
  }
});

test('legacy business doc gets settings defaults; tax/prefix validation', async () => {
  const legacy = Business.hydrate({ _id: oid(), owner: oid(), name: 'Old Salon', category: 'salon' });
  assert.equal(legacy.settings.timezone, 'Asia/Kolkata');
  assert.equal(legacy.settings.taxPercent, 0);
  assert.equal(legacy.settings.invoicePrefix, 'INV-');
  const bad = new Business({ owner: oid(), name: 'X', category: 'salon', settings: { taxPercent: 150 } });
  await assert.rejects(bad.validate());
  const badService = new Business({
    owner: oid(), name: 'X', category: 'salon',
    services: [{ name: 'Cut', price: -10, duration: 30 }],
  });
  await assert.rejects(badService.validate());
});

test('snapshot immutability: later price/name edits do not rewrite history', () => {
  const service = { _id: oid(), name: 'Haircut', price: 150, duration: 30 };
  const appt = new Appointment({
    user: oid(), business: oid(), service: 'Haircut',
    date: new Date(), timeSlot: '10:00', ...snapshotFromService(service),
  });
  const queue = new Queue({
    business: appt.business, tokenNumber: 1, queueDate: new Date(),
    ...queueSnapshotFromAppointment(appt),
  });
  service.price = 999; service.name = 'Premium Cut'; service.duration = 90;
  assert.equal(appt.priceSnapshot, 150);
  assert.equal(appt.priceSnapshotPaise, 15000);
  assert.equal(appt.serviceName, 'Haircut');
  assert.equal(queue.priceSnapshotPaise, 15000);
  assert.equal(queue.serviceName, 'Haircut');
  assert.equal(queue.durationSnapshot, 30);
});

test('service/staff/settings validation ranges', () => {
  // Require lazily: controller pulls notification/socket services.
  const { __test } = require('../controllers/businessController');
  assert.ok(__test.validateServicePayload({ name: 'Cut', price: 150, duration: 30 }).value);
  assert.ok(__test.validateServicePayload({ name: 'Cut', price: 100001 }).error);
  assert.ok(__test.validateServicePayload({ name: 'Cut', duration: 4 }).error);
  assert.ok(__test.validateServicePayload({ name: 'Cut', duration: 481 }).error);
  assert.ok(__test.validateServicePayload({ name: 'x'.repeat(121) }).error);
  const business = { services: [{ _id: 'svc1' }] };
  assert.ok(__test.validateStaffPayload(business, { name: 'Arun', phone: '+91 98765 43210', services: ['svc1'] }).value);
  assert.ok(__test.validateStaffPayload(business, { name: 'Arun', phone: 'call-me' }).error);
  assert.ok(__test.validateStaffPayload(business, { name: 'Arun', services: ['nope'] }).error);
  assert.ok(__test.validateStaffPayload(business, {
    name: 'Arun', availability: { monday: { open: '21:00', close: '09:00' } },
  }).error);
  assert.ok(__test.validateStaffPayload(business, {
    name: 'Arun', availability: { monday: { open: '9am', close: '21:00' } },
  }).error);
  assert.ok(__test.validateSettingsPayload({ taxPercent: 18, invoicePrefix: 'GST/INV-' }).value);
  assert.ok(__test.validateSettingsPayload({ taxPercent: 101 }).error);
  assert.ok(__test.validateSettingsPayload({ timezone: 'Mars/Olympus' }).error);
  assert.ok(__test.validateSettingsPayload({ invoicePrefix: 'bad prefix!' }).error);
});

test('setup seed: placeholder prices, idempotent, production-guarded', async () => {
  assert.ok(seed.PLACEHOLDER.services.every((s) => s.price === 0), 'placeholder prices are zero');
  assert.equal(seed.PLACEHOLDER.salonName, "Men's Salon");
  assert.throws(() => seed.assertEnvironmentAllowed({ NODE_ENV: 'production' }, []), /production/);
  seed.assertEnvironmentAllowed({ NODE_ENV: 'production' }, ['--allow-production']);
  seed.assertEnvironmentAllowed({ NODE_ENV: 'development' }, []);

  let stored = null;
  const FakeBusiness = {
    async findOne() { return stored; },
    async create(doc) {
      stored = {
        ...doc,
        _id: oid(),
        services: doc.services.map((s) => ({ ...s, _id: oid() })),
        staff: [],
        async save() { return this; },
      };
      return stored;
    },
  };
  const owner = { _id: oid() };
  const first = await seed.applySeed({ Business: FakeBusiness, owner });
  assert.equal(first.plan.create, true);
  assert.equal(stored.services.length, 3);
  assert.equal(stored.staff.length, 2);
  assert.equal(stored.staff[0].services.length, 3, 'barbers linked to services');
  const second = await seed.applySeed({ Business: FakeBusiness, owner });
  assert.equal(second.changed, false, 'second run adds nothing');
  assert.equal(stored.services.length, 3);
  assert.equal(stored.staff.length, 2);
});

test('migration: backfill plans on production-shaped fixtures + rollback', () => {
  const business = {
    _id: oid(), name: 'Legacy Salon',
    services: [{ _id: oid(), name: 'Haircut', price: 150, duration: 30 }],
  };
  const user = { _id: oid(), name: 'Ravi', phone: '9876543210' };
  const appointment = {
    _id: oid(), business: business._id, user: user._id, service: 'haircut',
    date: new Date(), timeSlot: '10:00', status: 'completed',
  };
  const queue = {
    _id: oid(), business: business._id, appointment: appointment._id,
    tokenNumber: 3, queueDate: new Date(), status: 'completed', walkInName: '',
  };
  const walkInQueue = { _id: oid(), business: business._id, tokenNumber: 4, walkInName: 'Guest' };

  const bizSet = migration.planBusinessBackfill(business);
  assert.equal(bizSet['settings.timezone'], 'Asia/Kolkata');
  const apptSet = migration.planAppointmentBackfill(appointment, business, user);
  assert.equal(apptSet.serviceName, 'haircut');
  assert.equal(String(apptSet.serviceId), String(business.services[0]._id));
  assert.equal(apptSet.priceSnapshot, 150);
  assert.equal(apptSet.priceSnapshotPaise, 15000);
  assert.equal(apptSet.customerPhone, '9876543210');
  // Queue backfills from the (already-planned) appointment snapshot.
  const migratedAppt = migration.applySetPlan({ ...appointment }, apptSet);
  const queueSet = migration.planQueueBackfill(queue, migratedAppt);
  assert.equal(queueSet.serviceName, 'haircut');
  assert.equal(queueSet.priceSnapshotPaise, 15000);
  assert.equal(queueSet.phone, '9876543210');
  assert.equal(migration.planQueueBackfill(walkInQueue, null).source, 'walkin');
  // Already-migrated docs plan to null (idempotent re-run).
  assert.equal(migration.planAppointmentBackfill(migratedAppt, business, user), null);

  // Rollback round-trip: apply then undo restores the original exactly.
  const doc = { _id: appointment._id, service: 'haircut', settings: { taxPercent: 5 } };
  const set = { serviceName: 'haircut', 'settings.timezone': 'Asia/Kolkata', 'settings.taxPercent': 0 };
  const before = JSON.parse(JSON.stringify(doc));
  migration.applySetPlan(doc, set);
  const undo = migration.rollbackPlan(before, set);
  assert.deepEqual(Object.keys(undo.$unset).sort(), ['serviceName', 'settings.timezone']);
  assert.equal(undo.$set['settings.taxPercent'], 5);
});
