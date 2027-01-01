const Counter = require('../models/Counter');
const Queue = require('../models/Queue');
const { getTodayRange, istDateKey } = require('../utils/helpers');

/**
 * Atomic queue-token issuance (Phase 0).
 *
 * Tokens are issued ONLY at queue entry (join / walk-in / approved check-in /
 * pay-at-business queue creation), never at booking time. Each business/day
 * has a Counter document incremented with findOneAndUpdate($inc), which is
 * atomic in MongoDB, so concurrent entries cannot share a number. The unique
 * index on Queue {business, queueDate, tokenNumber} is the backstop.
 *
 * Models are injectable for unit tests.
 */
async function nextTokenNumber(businessId, { CounterModel = Counter, QueueModel = Queue } = {}) {
  const key = `token:${istDateKey()}`;

  const existing = await CounterModel.findOne({ business: businessId, key });
  if (!existing) {
    // First issuance for this business/day: seed from tokens already in
    // today's queue (e.g. issued before this deploy) so we never reissue one.
    const { start, end } = getTodayRange();
    const latest = await QueueModel.findOne({
      business: businessId,
      queueDate: { $gte: start, $lte: end },
    }).sort({ tokenNumber: -1 }).select('tokenNumber');
    const seed = latest?.tokenNumber || 0;
    try {
      await CounterModel.create({ business: businessId, key, seq: seed });
    } catch (err) {
      // A concurrent first-issuance seeded it first; that is fine.
      if (err.code !== 11000) throw err;
    }
  }

  const counter = await CounterModel.findOneAndUpdate(
    { business: businessId, key },
    { $inc: { seq: 1 } },
    { new: true, upsert: true }
  );
  return counter.seq;
}

/**
 * Create a Queue entry with a freshly issued token. Retries on the unique
 * index (duplicate key) so a pre-existing token can never break queue entry.
 */
async function createQueueEntry(data, deps = {}) {
  const QueueModel = deps.QueueModel || Queue;
  let lastError;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const tokenNumber = await nextTokenNumber(data.business, deps);
    try {
      const queue = await QueueModel.create({ ...data, tokenNumber });
      return { queue, tokenNumber };
    } catch (err) {
      if (err.code !== 11000) throw err;
      lastError = err;
    }
  }
  throw lastError;
}

module.exports = { nextTokenNumber, createQueueEntry };
