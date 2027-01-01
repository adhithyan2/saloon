/**
 * DEVELOPMENT-ONLY cleanup script.
 *
 * Deletes every `QB Demo` business and all related records created by the
 * dev-seed scripts (dev-seed-compare.js / dev-seed-profile.js / dev-seed-crowd.js):
 *   - QB Demo businesses
 *   - their appointments, queues, reviews, notifications, message logs
 *   - demo user accounts (email starts with `qb-demo-`)
 *
 * Usage (Phase 7: dry-run by default):
 *   node scripts/cleanup-demo-data.js                    # dry run, deletes nothing
 *   node scripts/cleanup-demo-data.js --apply            # delete demo/placeholder records
 *   node scripts/cleanup-demo-data.js --apply --allow-production
 *                                                        # required in production
 * Also removes the Phase 1 PLACEHOLDER salon seed business.
 */

require('dotenv').config();
const APPLY = process.argv.includes('--apply');
if (process.env.NODE_ENV === 'production' && APPLY && !process.argv.includes('--allow-production')) {
  console.error('Refusing to delete in production without --allow-production.');
  process.exit(1);
}

const mongoose = require('mongoose');
const Business = require('../models/Business');
const User = require('../models/User');
const Queue = require('../models/Queue');
const Appointment = require('../models/Appointment');
const Review = require('../models/Review');
const Notification = require('../models/Notification');
const MessageLog = require('../models/MessageLog');
const Bill = require('../models/Bill');
const Payment = require('../models/Payment');
const Expense = require('../models/Expense');
const Product = require('../models/Product');
const StockMovement = require('../models/StockMovement');
const CustomerProfile = require('../models/CustomerProfile');
const Counter = require('../models/Counter');

const MONGODB_URI = process.env.MONGODB_URI;

const DEMO_NAME_REGEX = /^(QB Demo|PLACEHOLDER)/i;
const DEMO_EMAIL_REGEX = /^qb-demo-/i;

const DRY_RUN = !APPLY;

async function main() {
  if (!MONGODB_URI) {
    console.error('MONGODB_URI not set. Exiting.');
    process.exit(1);
  }
  await mongoose.connect(MONGODB_URI, { serverSelectionTimeoutMS: 20000 });
  console.log('[cleanup-demo-data] Connected to MongoDB.');

  const businesses = await Business.find({ name: DEMO_NAME_REGEX }).select('_id name');
  const businessIds = businesses.map((b) => b._id);
  console.log(`[cleanup-demo-data] Found ${businessIds.length} demo businesses:`);
  businesses.forEach((b) => console.log(`  - ${b.name} (${b._id})`));

  const demoUsers = await User.find({ email: DEMO_EMAIL_REGEX }).select('_id email');
  const demoUserIds = demoUsers.map((u) => u._id);
  console.log(`[cleanup-demo-data] Found ${demoUserIds.length} demo users:`);
  demoUsers.forEach((u) => console.log(`  - ${u.email} (${u._id})`));

  if (businessIds.length === 0 && demoUserIds.length === 0) {
    console.log('[cleanup-demo-data] Nothing to clean.');
    await mongoose.disconnect();
    return;
  }

  const plans = [];
  if (businessIds.length > 0) {
    plans.push(
      ['Appointment', () => Appointment.countDocuments({ business: { $in: businessIds } }), () => Appointment.deleteMany({ business: { $in: businessIds } })],
      ['Queue', () => Queue.countDocuments({ business: { $in: businessIds } }), () => Queue.deleteMany({ business: { $in: businessIds } })],
      ['Review', () => Review.countDocuments({ business: { $in: businessIds } }), () => Review.deleteMany({ business: { $in: businessIds } })],
      ['Notification (data.business)', () => Notification.countDocuments({ 'data.business': { $in: businessIds } }), () => Notification.deleteMany({ 'data.business': { $in: businessIds } })],
      ['MessageLog (business)', () => MessageLog.countDocuments({ business: { $in: businessIds } }), () => MessageLog.deleteMany({ business: { $in: businessIds } })],
      ['Bill', () => Bill.countDocuments({ business: { $in: businessIds } }), () => Bill.deleteMany({ business: { $in: businessIds } })],
      ['Payment', () => Payment.countDocuments({ business: { $in: businessIds } }), () => Payment.deleteMany({ business: { $in: businessIds } })],
      ['Expense', () => Expense.countDocuments({ business: { $in: businessIds } }), () => Expense.deleteMany({ business: { $in: businessIds } })],
      ['StockMovement', () => StockMovement.countDocuments({ business: { $in: businessIds } }), () => StockMovement.deleteMany({ business: { $in: businessIds } })],
      ['Product', () => Product.countDocuments({ business: { $in: businessIds } }), () => Product.deleteMany({ business: { $in: businessIds } })],
      ['CustomerProfile', () => CustomerProfile.countDocuments({ business: { $in: businessIds } }), () => CustomerProfile.deleteMany({ business: { $in: businessIds } })],
      ['Counter', () => Counter.countDocuments({ business: { $in: businessIds } }), () => Counter.deleteMany({ business: { $in: businessIds } })],
      ['Business', () => Promise.resolve(businessIds.length), () => Business.deleteMany({ _id: { $in: businessIds } })],
    );
  }
  if (demoUserIds.length > 0) {
    plans.push(
      ['Notification (demo user)', () => Notification.countDocuments({ user: { $in: demoUserIds } }), () => Notification.deleteMany({ user: { $in: demoUserIds } })],
      ['MessageLog (demo user)', () => MessageLog.countDocuments({ user: { $in: demoUserIds } }), () => MessageLog.deleteMany({ user: { $in: demoUserIds } })],
      ['User', () => Promise.resolve(demoUserIds.length), () => User.deleteMany({ _id: { $in: demoUserIds } })],
    );
  }

  for (const [label, countFn, run] of plans) {
    const count = await countFn();
    console.log(`[cleanup-demo-data] ${DRY_RUN ? '[dry] would delete' : 'deleting'} ${count} ${label}`);
    if (!DRY_RUN) await run();
  }

  if (DRY_RUN) {
    console.log('[cleanup-demo-data] Dry run complete. Re-run with --apply to delete.');
  } else {
    console.log('[cleanup-demo-data] Done.');
  }

  await mongoose.disconnect();
}

if (require.main === module) {
  main().catch((err) => {
    console.error('[cleanup-demo-data] Error:', err.message);
    process.exit(1);
  });
}
module.exports = { DEMO_NAME_REGEX, DEMO_EMAIL_REGEX };
