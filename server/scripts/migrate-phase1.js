/**
 * Phase 1 data migration: backfill salon-foundation fields on existing
 * documents where the data already exists somewhere (service snapshots
 * from the business's service list, queue snapshots from the linked
 * appointment, business settings defaults, customer name/phone from the
 * user record). Nothing is invented: fields with no source stay unset.
 *
 * Usage:
 *   node scripts/migrate-phase1.js                  # dry-run (default)
 *   node scripts/migrate-phase1.js --apply          # write + backup
 *   node scripts/migrate-phase1.js --rollback <runId>
 *
 * --apply first copies every document it will change into the
 * `phase1_migration_backups` collection under a runId, then updates.
 * --rollback restores those originals (fields added by the migration are
 * unset again). Dry-run never writes. Back up the database before --apply
 * regardless; never run against a database you cannot restore.
 */
const { rupeesToPaise } = require('../utils/money');

const SETTINGS_DEFAULTS = {
  timezone: 'Asia/Kolkata', taxPercent: 0, invoicePrefix: 'INV-',
  tokenPrefix: 'T-', queueMergePolicy: 'token_order', commissionPercent: 0,
};

function planBusinessBackfill(business) {
  const set = {};
  const settings = business.settings || {};
  for (const [key, value] of Object.entries(SETTINGS_DEFAULTS)) {
    if (settings[key] === undefined || settings[key] === null || settings[key] === '') {
      set[`settings.${key}`] = value;
    }
  }
  return Object.keys(set).length ? set : null;
}

function matchService(business, serviceName) {
  if (!business || !serviceName) return null;
  const wanted = String(serviceName).trim().toLowerCase();
  return (business.services || []).find((s) => String(s.name).trim().toLowerCase() === wanted) || null;
}

function planAppointmentBackfill(appointment, business, user) {
  const set = {};
  const matched = matchService(business, appointment.serviceName || appointment.service);
  if (!appointment.serviceName && appointment.service) set.serviceName = appointment.service;
  if (!appointment.serviceId && matched) set.serviceId = matched._id;
  if (appointment.priceSnapshot == null && matched) set.priceSnapshot = Number(matched.price) || 0;
  if (appointment.durationSnapshot == null && matched) set.durationSnapshot = Number(matched.duration) || undefined;
  const priceRupees = appointment.priceSnapshot != null ? appointment.priceSnapshot : set.priceSnapshot;
  if (appointment.priceSnapshotPaise == null && priceRupees != null) {
    set.priceSnapshotPaise = rupeesToPaise(priceRupees);
  }
  if (!appointment.source) set.source = 'online';
  if (!appointment.customerName && user?.name) set.customerName = user.name;
  if (!appointment.customerPhone && user?.phone) set.customerPhone = user.phone;
  if (set.durationSnapshot === undefined) delete set.durationSnapshot;
  return Object.keys(set).length ? set : null;
}

function planQueueBackfill(queue, appointment) {
  const set = {};
  if (appointment) {
    if (!queue.serviceId && appointment.serviceId) set.serviceId = appointment.serviceId;
    if (!queue.serviceName && (appointment.serviceName || appointment.service)) {
      set.serviceName = appointment.serviceName || appointment.service;
    }
    if (queue.priceSnapshotPaise == null) {
      if (appointment.priceSnapshotPaise != null) set.priceSnapshotPaise = appointment.priceSnapshotPaise;
      else if (appointment.priceSnapshot != null) set.priceSnapshotPaise = rupeesToPaise(appointment.priceSnapshot);
    }
    if (queue.durationSnapshot == null && appointment.durationSnapshot != null) {
      set.durationSnapshot = appointment.durationSnapshot;
    }
    if (!queue.staffId && appointment.staffId) set.staffId = appointment.staffId;
    if (!queue.staffName && appointment.staffName) set.staffName = appointment.staffName;
    if (!queue.phone && appointment.customerPhone) set.phone = appointment.customerPhone;
    if (!queue.source) set.source = appointment.source || 'online';
  } else if (!queue.source) {
    set.source = queue.walkInName ? 'walkin' : 'online';
  }
  return Object.keys(set).length ? set : null;
}

/** Apply dotted-path $set plans to plain docs (used by tests + rollback). */
function applySetPlan(doc, set) {
  for (const [path, value] of Object.entries(set || {})) {
    const parts = path.split('.');
    let target = doc;
    for (const part of parts.slice(0, -1)) {
      if (target[part] == null || typeof target[part] !== 'object') target[part] = {};
      target = target[part];
    }
    target[parts[parts.length - 1]] = value;
  }
  return doc;
}

/** Build the update that undoes a $set plan given the pre-migration doc. */
function rollbackPlan(before, set) {
  const restore = {};
  const unset = {};
  for (const path of Object.keys(set || {})) {
    const parts = path.split('.');
    let target = before;
    for (const part of parts) target = target == null ? undefined : target[part];
    if (target === undefined) unset[path] = '';
    else restore[path] = target;
  }
  const update = {};
  if (Object.keys(restore).length) update.$set = restore;
  if (Object.keys(unset).length) update.$unset = unset;
  return update;
}

async function main() {
  require('dotenv').config();
  const mongoose = require('mongoose');
  if (!process.env.MONGODB_URI) { console.error('MONGODB_URI not configured in server/.env'); process.exit(1); }
  const Business = require('../models/Business');
  const Appointment = require('../models/Appointment');
  const Queue = require('../models/Queue');
  const User = require('../models/User');
  const apply = process.argv.includes('--apply');
  const rollbackIdx = process.argv.indexOf('--rollback');
  const rollbackRunId = rollbackIdx >= 0 ? process.argv[rollbackIdx + 1] : null;
  if (rollbackIdx >= 0 && !rollbackRunId) { console.error('--rollback needs a runId'); process.exit(1); }

  await mongoose.connect(process.env.MONGODB_URI);
  const backups = mongoose.connection.collection('phase1_migration_backups');
  try {
    if (rollbackRunId) {
      const rows = await backups.find({ runId: rollbackRunId }).toArray();
      if (!rows.length) { console.error(`No backups found for runId ${rollbackRunId}`); process.exit(1); }
      const models = { businesses: Business, appointments: Appointment, queues: Queue };
      for (const row of rows) {
        await models[row.collection].updateOne({ _id: row.docId }, rollbackPlan(row.before, row.appliedSet));
      }
      console.log(`Rolled back ${rows.length} document(s) from run ${rollbackRunId}.`);
      return;
    }

    const [businesses, appointments, queues, users] = await Promise.all([
      Business.find({}).lean(), Appointment.find({}).lean(), Queue.find({}).lean(),
      User.find({}).select('name phone').lean(),
    ]);
    const businessById = new Map(businesses.map((b) => [String(b._id), b]));
    const userById = new Map(users.map((u) => [String(u._id), u]));
    const appointmentById = new Map(appointments.map((a) => [String(a._id), a]));

    const jobs = [];
    for (const b of businesses) { const set = planBusinessBackfill(b); if (set) jobs.push({ collection: 'businesses', model: Business, doc: b, set }); }
    for (const a of appointments) {
      const set = planAppointmentBackfill(a, businessById.get(String(a.business)), userById.get(String(a.user)));
      if (set) jobs.push({ collection: 'appointments', model: Appointment, doc: a, set });
    }
    for (const q of queues) {
      const set = planQueueBackfill(q, q.appointment ? appointmentById.get(String(q.appointment)) : null);
      if (set) jobs.push({ collection: 'queues', model: Queue, doc: q, set });
    }

    const counts = jobs.reduce((acc, j) => ({ ...acc, [j.collection]: (acc[j.collection] || 0) + 1 }), {});
    console.log(`${apply ? 'APPLY' : 'DRY-RUN'}: ${jobs.length} document(s) to backfill`, counts);
    if (!apply) { console.log('No writes made. Pass --apply to backfill (originals are backed up first).'); return; }

    const runId = `phase1-${new Date().toISOString()}`;
    for (const job of jobs) {
      await backups.insertOne({ runId, collection: job.collection, docId: job.doc._id, before: job.doc, appliedSet: job.set, at: new Date() });
      await job.model.updateOne({ _id: job.doc._id }, { $set: job.set });
    }
    console.log(`Backfilled ${jobs.length} document(s). Rollback: node scripts/migrate-phase1.js --rollback ${runId}`);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}

module.exports = {
  SETTINGS_DEFAULTS, planBusinessBackfill, planAppointmentBackfill,
  planQueueBackfill, applySetPlan, rollbackPlan,
};
