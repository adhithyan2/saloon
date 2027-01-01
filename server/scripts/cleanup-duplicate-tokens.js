/**
 * Phase 0 migration helper: find (and optionally fix) duplicate queue tokens
 * before the unique index {business, queueDate, tokenNumber} is created.
 *
 * Usage:
 *   node scripts/cleanup-duplicate-tokens.js           # dry-run (default): report only
 *   node scripts/cleanup-duplicate-tokens.js --apply   # renumber duplicates
 *
 * Dry-run never writes. --apply keeps the earliest entry's token and assigns
 * fresh numbers (continuing after that day's maximum) to later duplicates,
 * syncing linked Appointment.tokenNumber. Run during closed hours; tokens
 * already shown to customers that day will change for renumbered entries.
 * Never point this at a database you have not backed up.
 */
require('dotenv').config();
const mongoose = require('mongoose');
const Queue = require('../models/Queue');
const Appointment = require('../models/Appointment');
const Counter = require('../models/Counter');
const { istDateKey } = require('../utils/helpers');

const APPLY = process.argv.includes('--apply');

async function main() {
  if (!process.env.MONGODB_URI || process.env.MONGODB_URI.includes('<username>')) {
    console.error('MONGODB_URI not configured in server/.env');
    process.exit(1);
  }
  await mongoose.connect(process.env.MONGODB_URI);
  console.log(APPLY ? 'APPLY mode: duplicates will be renumbered.' : 'DRY-RUN mode: no writes. Pass --apply to fix.');

  const groups = await Queue.aggregate([
    {
      $group: {
        _id: { business: '$business', queueDate: '$queueDate', tokenNumber: '$tokenNumber' },
        ids: { $push: '$_id' },
        count: { $sum: 1 },
      },
    },
    { $match: { count: { $gt: 1 } } },
    { $sort: { '_id.queueDate': 1, '_id.tokenNumber': 1 } },
  ]);

  if (groups.length === 0) {
    console.log('No duplicate tokens found. Safe to create the unique index.');
    await mongoose.disconnect();
    return;
  }

  console.log(`Found ${groups.length} duplicate token group(s):`);
  for (const group of groups) {
    const { business, queueDate, tokenNumber } = group._id;
    console.log(`  business=${business} date=${new Date(queueDate).toISOString()} token=${tokenNumber} entries=${group.count}`);

    if (!APPLY) continue;

    const entries = await Queue.find({ _id: { $in: group.ids } }).sort({ createdAt: 1 });
    const dayStart = new Date(queueDate);
    const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000 - 1);
    const latest = await Queue.findOne({
      business,
      queueDate: { $gte: dayStart, $lte: dayEnd },
    }).sort({ tokenNumber: -1 }).select('tokenNumber');
    let next = (latest?.tokenNumber || tokenNumber) + 1;

    // Keep entries[0]; renumber the rest.
    for (const entry of entries.slice(1)) {
      entry.tokenNumber = next;
      await entry.save();
      if (entry.appointment) {
        await Appointment.findByIdAndUpdate(entry.appointment, { tokenNumber: next });
      }
      console.log(`    renumbered queue ${entry._id} -> token ${next}`);
      next += 1;
    }

    // Keep today's counter ahead of every issued token.
    if (istDateKey(dayStart) === istDateKey()) {
      await Counter.findOneAndUpdate(
        { business, key: `token:${istDateKey()}` },
        { $max: { seq: next - 1 } },
        { upsert: true }
      );
    }
  }

  console.log(APPLY ? 'Done. Re-run without --apply to verify zero duplicates.' : 'Dry-run complete. Re-run with --apply during closed hours to fix.');
  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error(err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
