const Queue = require('../models/Queue');
const CustomerProfile = require('../models/CustomerProfile');
const { getTodayRange, dayRangeForDateKey, istDateKey, appointmentDateTimeIST } = require('../utils/helpers');
const { styleView } = require('../config/haircutStyles');

/**
 * Phase 3 unified-queue core: one ordering implementation shared by the
 * owner queue, barber My Day, ETA state, notifications and call-next, plus
 * queue-settings enforcement, walk-in customer-profile linking, token
 * labels / WhatsApp share links, and the atomic call-next claim.
 *
 * Ordering policies (Business.settings.queueMergePolicy):
 * - token_order: strict token sequence (first token issued, first served).
 * - appointment_priority: an appointment's effective time is its slot time
 *   minus the grace period, but never before the customer actually checked
 *   in — so an on-time appointment steps ahead of walk-ins who arrived
 *   inside the grace window, an early check-in does not jump walk-ins who
 *   arrived before the grace window, and a LATE appointment queues from
 *   its arrival time (it does not jump people already waiting). Walk-ins
 *   use arrival time. Ties break by token.
 * - barber_fairness: salon view round-robins across barbers (one customer
 *   per barber in turn), starting with the barber who is free / has served
 *   fewest today; within a barber, token order. A per-barber view is just
 *   that barber's token order.
 * In every policy in_service/called entries stay ahead of waiting ones.
 */

const ACTIVE_STATUSES = ['waiting', 'called', 'in_service'];
const STATUS_RANK = {
  in_service: 0, called: 1, waiting: 2, skipped: 3, no_show: 3, completed: 4, cancelled: 5,
};

function entryTime(entry) {
  const t = entry?.createdAt ? new Date(entry.createdAt).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
}

function appointmentDateTime(entry) {
  const date = entry?.appointmentDate || entry?.appointment?.date;
  const timeSlot = entry?.appointmentTimeSlot || entry?.appointment?.timeSlot;
  if (!date || !timeSlot) return null;
  const dt = appointmentDateTimeIST(date, timeSlot);
  return dt && Number.isFinite(dt.getTime()) ? dt.getTime() : null;
}

function effectiveTime(entry, gracePeriodMin = 10) {
  const arrival = entryTime(entry);
  const slot = appointmentDateTime(entry);
  if (slot === null) return arrival;
  const graceMs = Math.max(0, Number(gracePeriodMin) || 0) * 60000;
  return Math.max(slot - graceMs, arrival);
}

function byToken(a, b) {
  return (Number(a.tokenNumber) || 0) - (Number(b.tokenNumber) || 0)
    || entryTime(a) - entryTime(b)
    || String(a._id).localeCompare(String(b._id));
}

function orderWaiting(entries, policy, opts = {}) {
  const waiting = [...entries];
  if (policy === 'appointment_priority') {
    return waiting.sort((a, b) => effectiveTime(a, opts.gracePeriodMin) - effectiveTime(b, opts.gracePeriodMin) || byToken(a, b));
  }
  if (policy === 'barber_fairness') {
    const context = opts.contextEntries || entries;
    const activeByStaff = new Map();
    const completedByStaff = new Map();
    for (const e of context) {
      const key = e.staffId ? String(e.staffId) : 'unassigned';
      if (e.status === 'called' || e.status === 'in_service') {
        activeByStaff.set(key, (activeByStaff.get(key) || 0) + 1);
      }
      if (e.status === 'completed') {
        completedByStaff.set(key, (completedByStaff.get(key) || 0) + 1);
      }
    }
    const groups = new Map();
    for (const e of waiting) {
      const key = e.staffId ? String(e.staffId) : 'unassigned';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    const orderedGroups = [...groups.entries()]
      .map(([key, rows]) => ({ key, rows: rows.sort(byToken) }))
      .sort((a, b) => (activeByStaff.get(a.key) || 0) - (activeByStaff.get(b.key) || 0)
        || (completedByStaff.get(a.key) || 0) - (completedByStaff.get(b.key) || 0)
        || byToken(a.rows[0], b.rows[0]));
    const out = [];
    let remaining = waiting.length;
    while (remaining > 0) {
      for (const group of orderedGroups) {
        if (group.rows.length) {
          out.push(group.rows.shift());
          remaining -= 1;
        }
      }
    }
    return out;
  }
  return waiting.sort(byToken); // token_order (default)
}

// Full-list ordering for owner/barber views: serving first, then waiting in
// policy order, then finished entries by token.
function orderQueue(entries, policy = 'token_order', opts = {}) {
  const rows = [...(entries || [])];
  const waiting = orderWaiting(rows.filter((e) => e.status === 'waiting'), policy, {
    ...opts,
    contextEntries: opts.contextEntries || rows,
  });
  const rest = rows.filter((e) => e.status !== 'waiting')
    .sort((a, b) => (STATUS_RANK[a.status] ?? 9) - (STATUS_RANK[b.status] ?? 9) || byToken(a, b));
  const serving = rest.filter((e) => e.status === 'in_service' || e.status === 'called');
  const done = rest.filter((e) => e.status !== 'in_service' && e.status !== 'called');
  return [...serving, ...waiting, ...done];
}

function queuePolicyOf(business) {
  const policy = business?.settings?.queueMergePolicy;
  return ['token_order', 'appointment_priority', 'barber_fairness'].includes(policy)
    ? policy
    : 'token_order';
}

function tokenPrefixOf(business) {
  const prefix = business?.settings?.tokenPrefix ?? business?.queueSettings?.tokenPrefix ?? 'T-';
  return String(prefix || '');
}

function tokenLabel(business, tokenNumber) {
  if (tokenNumber == null || tokenNumber === '') return '';
  return `${tokenPrefixOf(business)}${tokenNumber}`;
}

// Normalise an Indian phone to 10 digits for profile matching / wa.me.
// Returns '' when the input cannot be a usable phone number.
function normalizePhone(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  return digits.length === 10 ? digits : '';
}

function phoneVariants(normalized) {
  if (!normalized) return [];
  return [normalized, `+91${normalized}`, `91${normalized}`, `0${normalized}`];
}

// wa.me deep link (no paid integration): opens WhatsApp with the token
// message prefilled; the owner taps send. Null when no usable phone.
function whatsappTokenLink({ phone, businessName, label, serviceName, staffName } = {}) {
  const normalized = normalizePhone(phone);
  if (!normalized || !label) return null;
  const lines = [
    `Hello! Your token at ${businessName || 'the salon'} is ${label}.`,
    serviceName ? `Service: ${serviceName}${staffName ? ` with ${staffName}` : ''}.` : '',
    'Please wait for your turn — we will call your token.',
  ].filter(Boolean);
  return `https://wa.me/91${normalized}?text=${encodeURIComponent(lines.join('\n'))}`;
}

function decorateEntry(entry, business) {
  const plain = entry && typeof entry.toObject === 'function' ? entry.toObject() : { ...entry };
  const label = tokenLabel(business, plain.tokenNumber);
  const phone = plain.phone || plain.user?.phone || '';
  return {
    ...plain,
    // Haircut-style snapshot, normalised for legacy entries that
    // predate styles (flat fields + nested view for the owner queue).
    styleId: plain.styleId || plain.appointment?.styleId || '',
    styleName: plain.styleName || plain.appointment?.styleName || '',
    styleImage: plain.styleImage || plain.appointment?.styleImage || '',
    style: styleView(plain, plain.appointment),
    customerPhotoUrl: plain.customerPhotoUrl || plain.appointment?.customerPhotoUrl || '',
    tokenLabel: label,
    whatsappLink: whatsappTokenLink({
      phone,
      businessName: business?.name,
      label,
      serviceName: plain.serviceName || plain.service || plain.appointment?.service || '',
      staffName: plain.staffName || plain.appointment?.staffName || '',
    }),
  };
}

/**
 * Queue-settings gate checked before ANY new queue entry is created
 * (customer join, walk-in, check-in approval, pay-at-business entry):
 * paused queue, daily token cap, per-customer active-entry cap.
 * A cap of 0 means unlimited. Returns { ok } or { ok:false, status, message }.
 * Note: count-then-create is not atomic across concurrent requests; the
 * caps are salon guardrails, and the token counter itself stays atomic.
 */
async function checkQueueEntryAllowed({ business, identity = {}, QueueModel = Queue, skipDailyCap = false, dateKey } = {}) {
  const settings = business?.queueSettings || {};
  // Guest slot bookings may target a future date: caps then apply to that
  // date's queue, and pausing today's live queue does not block booking a
  // future slot. No dateKey = today (walk-ins, check-ins, requeue).
  const isToday = !dateKey || dateKey === istDateKey();
  if (settings.isPaused && isToday) {
    return { ok: false, status: 423, message: 'The queue is paused right now. Please try again shortly.' };
  }
  const { start, end } = dateKey ? dayRangeForDateKey(dateKey) : getTodayRange();
  const maxDaily = Number(settings.maxDailyTokens);
  if (!skipDailyCap && Number.isFinite(maxDaily) && maxDaily > 0) {
    const issuedToday = await QueueModel.countDocuments({
      business: business._id,
      queueDate: { $gte: start, $lte: end },
    });
    if (issuedToday >= maxDaily) {
      return { ok: false, status: 409, message: isToday ? 'Today\'s token limit is reached. Please book an appointment instead.' : 'The token limit for this date is reached. Please pick another date.' };
    }
  }
  const maxPerCustomer = Number(settings.maxQueuePerCustomer);
  if (Number.isFinite(maxPerCustomer) && maxPerCustomer > 0) {
    const or = [];
    if (identity.user) or.push({ user: identity.user });
    if (identity.customerProfile) or.push({ customerProfile: identity.customerProfile });
    const normalized = normalizePhone(identity.phone);
    if (normalized) or.push({ phone: { $in: phoneVariants(normalized) } });
    if (or.length) {
      const active = await QueueModel.countDocuments({
        business: business._id,
        queueDate: { $gte: start, $lte: end },
        status: { $in: ACTIVE_STATUSES },
        $or: or,
      });
      if (active >= maxPerCustomer) {
        return { ok: false, status: 409, message: 'You already have an active token in this queue.' };
      }
    }
  }
  return { ok: true };
}

/**
 * Find-or-create the salon-side CustomerProfile for a phone number, so a
 * repeat walk-in links to the same profile. Phone-less walk-ins get null
 * (no profile is invented for them). Handles the unique-index race.
 */
async function findOrCreateCustomerProfile({ businessId, name, phone, userId, CustomerProfileModel = CustomerProfile } = {}) {
  const normalized = normalizePhone(phone);
  if (!normalized) return null;
  const existing = await CustomerProfileModel.findOne({
    business: businessId,
    phone: { $in: phoneVariants(normalized) },
  });
  if (existing) {
    let dirty = false;
    if (existing.phone !== normalized) { existing.phone = normalized; dirty = true; }
    if (userId && !existing.user) { existing.user = userId; dirty = true; }
    if (name && !existing.name) { existing.name = name; dirty = true; }
    if (dirty && typeof existing.save === 'function') await existing.save();
    return existing;
  }
  try {
    return await CustomerProfileModel.create({
      business: businessId,
      name: String(name || '').trim() || 'Walk-in',
      phone: normalized,
      user: userId || null,
    });
  } catch (err) {
    if (err.code !== 11000) throw err;
    return CustomerProfileModel.findOne({ business: businessId, phone: normalized });
  }
}

/**
 * Atomic call-next claim. Candidates are ordered by the salon's merge
 * policy, then each is claimed with findOneAndUpdate({_id, status:'waiting'})
 * — MongoDB applies that transition atomically, so two devices calling
 * next at the same moment can never claim the same customer: the loser
 * gets null for that entry and moves to the next candidate.
 * staffId set = barber claiming only their own queue; null = owner salon-wide.
 */
async function claimNextQueueEntry({ business, staffId = null, QueueModel = Queue, now = new Date() } = {}) {
  const { start, end } = getTodayRange();
  const match = {
    business: business._id,
    queueDate: { $gte: start, $lte: end },
    status: { $in: ACTIVE_STATUSES.concat(['completed']) },
  };
  let query = QueueModel.find(match);
  if (query && typeof query.populate === 'function') {
    query = query.populate('appointment', 'date timeSlot service staffName');
  }
  if (query && typeof query.lean === 'function') query = query.lean();
  const rows = await query;
  const waiting = (rows || []).filter((e) => e.status === 'waiting'
    && (!staffId || String(e.staffId || '') === String(staffId)));
  const ordered = orderWaiting(waiting, queuePolicyOf(business), {
    gracePeriodMin: business?.appointmentSettings?.gracePeriodMin,
    contextEntries: rows || [],
  });
  for (const candidate of ordered) {
    const claimed = await QueueModel.findOneAndUpdate(
      { _id: candidate._id, business: business._id, status: 'waiting' },
      { $set: { status: 'called', calledAt: now } },
      { new: true }
    );
    if (claimed) return claimed;
  }
  return null;
}

module.exports = {
  ACTIVE_STATUSES,
  orderQueue,
  orderWaiting,
  effectiveTime,
  queuePolicyOf,
  tokenPrefixOf,
  tokenLabel,
  normalizePhone,
  phoneVariants,
  whatsappTokenLink,
  decorateEntry,
  checkQueueEntryAllowed,
  findOrCreateCustomerProfile,
  claimNextQueueEntry,
};
