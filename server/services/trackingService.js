const Queue = require('../models/Queue');
const Business = require('../models/Business');
const Appointment = require('../models/Appointment');
const CustomerProfile = require('../models/CustomerProfile');
const { dayRangeForDateKey, istDateKey } = require('../utils/helpers');
const {
  ACTIVE_STATUSES, orderQueue, queuePolicyOf, tokenLabel, normalizePhone,
} = require('./queueService');
const { activeStaffCount, expectedDurationFor } = require('./etaService');
const { styleView, customerPhotoView } = require('../config/haircutStyles');

/**
 * Guest queue tracking (no customer account).
 *
 * A guest proves ownership of a queue entry with the phone number used
 * at booking/walk-in. The tracking payload contains ONLY that guest's
 * own position facts (token, status, people ahead, ETA, next/called
 * flags) plus salon-level aggregates (now-serving token, waiting
 * count) — never other customers' names or phone numbers.
 *
 * aheadCount counts active (waiting/called/in_service) entries ahead
 * of this guest in the salon's merge-policy order, on the entry's own
 * queue date only. It is 0 once the guest is called / in service, and
 * isNext is true exactly when one person is ahead while waiting — the
 * "start coming now" moment.
 */

const idOf = (v) => (v && v._id ? v._id : v);

async function maybeSelect(query, select) {
  let q = query;
  if (q && typeof q.select === 'function') q = q.select(select);
  return q;
}

async function safeAwait(value) {
  try { return await value; } catch { return null; }
}

/** Phone numbers that prove ownership of this queue entry. */
function entryPhones(queue, appointment, profile) {
  return [queue?.phone, appointment?.customerPhone, profile?.phone]
    .map((p) => normalizePhone(p))
    .filter(Boolean);
}

function phoneMatchesEntry(queue, appointment, profile, phone) {
  const normalized = normalizePhone(phone);
  if (!normalized) return false;
  return entryPhones(queue, appointment, profile).includes(normalized);
}

/**
 * Build the redacted tracking payload for one queue entry.
 * `entries` = active entries for the same business + queue date.
 * Pure (given business + entries) so it is unit-testable.
 */
function buildTracking({ queue, business, entries = [], appointment = null, now = new Date() }) {
  const policy = queuePolicyOf(business);
  const ordered = orderQueue(entries, policy, {
    gracePeriodMin: business?.appointmentSettings?.gracePeriodMin,
  });
  const index = ordered.findIndex((e) => String(e._id) === String(queue._id));
  const status = queue.status;
  const aheadEntries = status === 'waiting' && index > 0 ? ordered.slice(0, index) : [];
  const aheadCount = status === 'waiting' && index >= 0 ? index : 0;

  const remainingFor = (entry) => {
    let dur = expectedDurationFor(entry, business, null);
    const since = entry.status === 'in_service'
      ? entry.startedAt
      : entry.status === 'called' ? entry.calledAt : null;
    if (since) {
      const elapsedMin = (now.getTime() - new Date(since).getTime()) / 60000;
      dur = Math.max(0, dur - elapsedMin);
    }
    return dur;
  };
  const etaMinutes = status === 'waiting'
    ? Math.ceil(aheadEntries.reduce((sum, e) => sum + remainingFor(e), 0)
      / Math.max(1, activeStaffCount(business)))
    : 0;

  const nowServingEntry = ordered.find((e) => e.status === 'in_service')
    || ordered.find((e) => e.status === 'called')
    || null;
  const waitingCount = ordered.filter((e) => e.status === 'waiting').length;
  const queueDate = queue.queueDate ? istDateKey(queue.queueDate) : null;
  const label = tokenLabel(business, queue.tokenNumber);
  const nowServingTokenLabel = nowServingEntry
    ? tokenLabel(business, nowServingEntry.tokenNumber)
    : null;

  return {
    queueId: queue._id,
    id: queue._id,
    tokenNumber: queue.tokenNumber,
    tokenLabel: label,
    status,
    aheadCount,
    peopleAhead: aheadCount,
    etaMinutes,
    estimatedWaitTime: etaMinutes,
    isNext: status === 'waiting' && aheadCount === 1,
    isCalled: status === 'called',
    isInService: status === 'in_service',
    salonName: business?.name || '',
    businessName: business?.name || '',
    serviceId: queue.serviceId || appointment?.serviceId || null,
    serviceName: queue.serviceName || appointment?.serviceName || appointment?.service || '',
    // Chosen haircut style (guest's own booking fact, not PII): nested
    // view + flat snapshot fields; null/'' when no style was picked.
    style: styleView(queue, appointment),
    styleId: queue.styleId || appointment?.styleId || null,
    styleName: queue.styleName || appointment?.styleName || '',
    styleImage: queue.styleImage || appointment?.styleImage || '',
    // Guest's own consented selfie ('' when not shared).
    customerPhotoUrl: customerPhotoView(queue, appointment),
    staffId: queue.staffId || appointment?.staffId || null,
    staffName: queue.staffName || appointment?.staffName || '',
    barberName: queue.staffName || appointment?.staffName || '',
    nowServingTokenLabel,
    nowServing: nowServingTokenLabel,
    currentTokenLabel: nowServingTokenLabel,
    waitingCount,
    queueDate,
    date: queueDate,
    timeSlot: queue.appointmentTimeSlot || appointment?.timeSlot || null,
    queuePaused: Boolean(business?.queueSettings?.isPaused),
    updatedAt: new Date(now).toISOString(),
  };
}

async function loadEntryContext(queue) {
  const [business, appointment, profile] = await Promise.all([
    safeAwait(maybeSelect(
      Business.findById(queue.business),
      'name avgServiceTime services staff settings queueSettings appointmentSettings'
    )),
    queue.appointment ? safeAwait(Appointment.findById(idOf(queue.appointment))) : null,
    queue.customerProfile ? safeAwait(CustomerProfile.findById(idOf(queue.customerProfile))) : null,
  ]);
  return { business, appointment, profile };
}

async function loadSameDayEntries(queue) {
  const dateKey = istDateKey(queue.queueDate);
  const { start, end } = dayRangeForDateKey(dateKey);
  let query = Queue.find({
    business: queue.business,
    queueDate: { $gte: start, $lte: end },
    status: { $in: ACTIVE_STATUSES },
  });
  if (query && typeof query.sort === 'function') query = query.sort({ tokenNumber: 1 });
  if (query && typeof query.lean === 'function') query = query.lean();
  const rows = (await query) || [];
  // The guest's own entry must be present for ordering even if a test
  // double / race omitted it; terminal entries stay out of the list.
  if (ACTIVE_STATUSES.includes(queue.status)
    && !rows.some((r) => String(r._id) === String(queue._id))) {
    rows.push(queue);
  }
  return rows;
}

/**
 * Phone-verified tracking lookup. Returns the tracking payload, or
 * null when the entry does not exist OR the phone does not match —
 * callers must answer both with the same 404 (no existence leak).
 */
async function loadGuestTracking(queueId, phone) {
  if (!queueId || !normalizePhone(phone)) return null;
  const queue = await safeAwait(Queue.findById(queueId));
  if (!queue) return null;
  const { business, appointment, profile } = await loadEntryContext(queue);
  if (!phoneMatchesEntry(queue, appointment, profile, phone)) return null;
  const entries = await loadSameDayEntries(queue);
  return buildTracking({ queue, business, entries, appointment });
}

/**
 * Internal tracking payload without the phone check. ONLY for pushing
 * to a socket room whose guest already proved the phone at join time.
 */
async function buildTrackingById(queueId) {
  const queue = await safeAwait(Queue.findById(queueId));
  if (!queue) return null;
  const { business, appointment } = await loadEntryContext(queue);
  const entries = await loadSameDayEntries(queue);
  return buildTracking({ queue, business, entries, appointment });
}

module.exports = {
  buildTracking,
  loadGuestTracking,
  buildTrackingById,
  phoneMatchesEntry,
};
