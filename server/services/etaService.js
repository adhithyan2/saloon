/**
 * Salon — ETA & live queue state service.
 *
 * The estimated waiting time is computed from the actual live queue rather
 * than a hardcoded value:
 *
 *   peopleAhead = every active (waiting / called) customer with a lower token
 *   workload     = sum of each person-ahead's service duration
 *                  (called customers only contribute their REMAINING time)
 *   activeStaff  = number of staff currently on duty & not on break
 *                  (never less than 1, so the formula is defined even when
 *                   a business has not configured staff)
 *   etaMinutes   = ceil(workload / activeStaff)
 *
 * Parallel service: with 2 staff serving simultaneously the workload is
 * divided across them, which models a real multi-chair salon instead of
 * assuming a single server.
 *
 * Fallbacks (never "unavailable" when the queue genuinely has data):
 *   - A customer's service duration comes from the business's service record.
 *   - If that is missing, business.avgServiceTime is used.
 *   - If that is missing, DEFAULT_SERVICE_DURATION (30 min) is used.
 */

const Queue = require('../models/Queue');
const Business = require('../models/Business');
const { getTodayRange, timeToMinutes } = require('../utils/helpers');
const { orderQueue, queuePolicyOf, tokenLabel, whatsappTokenLink } = require('./queueService');
const { styleView } = require('../config/haircutStyles');

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;
const IST_DAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const DEFAULT_SERVICE_DURATION = 30;

function getNowIst() {
  const now = new Date();
  return {
    now,
    dayName: IST_DAY_NAMES[new Date(now.getTime() + IST_OFFSET_MS).getUTCDay()],
    nowMin: new Date(now.getTime() + IST_OFFSET_MS).getUTCHours() * 60 + new Date(now.getTime() + IST_OFFSET_MS).getUTCMinutes(),
  };
}

/**
 * Resolve the service duration (minutes) for a queue entry.
 * @param {object} business  lean Business doc (services array present)
 * @param {object|null} appointment populated appointment doc (or null for walk-ins)
 */
function serviceDurationFor(business, appointment) {
  if (appointment && Number(appointment.durationSnapshot) > 0) return Number(appointment.durationSnapshot);
  const svc = appointment?.service
    ? (business.services || []).find(
        (s) => s && String(s.name).trim().toLowerCase() === String(appointment.service).trim().toLowerCase()
      )
    : null;
  if (svc && Number(svc.duration) > 0) return Number(svc.duration);
  if (business && Number(business.avgServiceTime) > 0) return Number(business.avgServiceTime);
  return DEFAULT_SERVICE_DURATION;
}

/**
 * Number of staff that can serve customers RIGHT NOW.
 * Only active staff whose current availability window includes now and who are
 * not on a break count as serving staff.
 */
function activeStaffCount(business) {
  if (!business || !Array.isArray(business.staff) || business.staff.length === 0) return 1;
  const { dayName, nowMin } = getNowIst();
  const serving = business.staff.filter((s) => {
    if (!s || s.isActive === false) return false;
    const day = s.availability && s.availability[dayName];
    if (!day || day.off) return false;
    const open = timeToMinutes(day.open);
    const close = timeToMinutes(day.close);
    if (open === null || close === null || close <= open) return false;
    if (nowMin < open || nowMin >= close) return false;
    const breakStart = timeToMinutes(day.breakStart);
    const breakEnd = timeToMinutes(day.breakEnd);
    if (breakStart !== null && breakEnd !== null && nowMin >= breakStart && nowMin < breakEnd) return false;
    return true;
  });
  return Math.max(1, serving.length);
}

/**
 * Phase 3: average ACTUAL durations from today's completed entries, keyed
 * by service and by barber, so ETA learns from real service times instead
 * of only the catalogue duration. Pure function (unit-tested).
 */
function averageActualDurations(completedRows) {
  const byService = new Map();
  const byStaff = new Map();
  const add = (map, key, value) => {
    if (!key) return;
    const cur = map.get(key) || { total: 0, count: 0 };
    cur.total += value;
    cur.count += 1;
    map.set(key, cur);
  };
  for (const row of completedRows || []) {
    const actual = Number(row?.actualDurationMin);
    if (!(actual > 0)) continue;
    add(byService, row.serviceId ? String(row.serviceId) : null, actual);
    add(byStaff, row.staffId ? String(row.staffId) : null, actual);
  }
  const finish = (map) => new Map([...map.entries()].map(([k, v]) => [k, v.total / v.count]));
  return { byService: finish(byService), byStaff: finish(byStaff) };
}

// Expected minutes for one entry: actual average (service, then barber)
// wins over the duration snapshot, which wins over catalogue/avg fallbacks.
function expectedDurationFor(entry, business, actuals) {
  if (actuals && entry?.serviceId && actuals.byService.has(String(entry.serviceId))) {
    return actuals.byService.get(String(entry.serviceId));
  }
  if (actuals && entry?.staffId && actuals.byStaff.has(String(entry.staffId))) {
    return actuals.byStaff.get(String(entry.staffId));
  }
  if (Number(entry?.durationSnapshot) > 0) return Number(entry.durationSnapshot);
  return serviceDurationFor(business, entry?.appointment || entry);
}

/**
 * Snapshot ETA used to seed a new queue entry's estimatedWaitTime.
 * Unlike computeQueueState this only needs the business doc (service time +
 * staff), so it can run right after a token is issued. The live number is
 * always recomputed by computeQueueState on the next broadcast.
 */
function estimateWaitMinutes(peopleAhead, business) {
  let avg = business ? Number(business.avgServiceTime) : 0;
  if (!(avg > 0)) avg = DEFAULT_SERVICE_DURATION;
  const ahead = Math.max(0, Number(peopleAhead) || 0);
  return Math.ceil((ahead * avg) / Math.max(1, activeStaffCount(business)));
}

/**
 * Whether the business is open right now, based on today's openingHours.
 */
function businessIsOpen(business) {
  if (!business) return false;
  const { dayName, nowMin } = getNowIst();

  const hours = Array.isArray(business.openingHours) ? business.openingHours : [];
  const entry = hours.find((h) => h && String(h.day || '').trim().toLowerCase() === dayName);
  if (entry) {
    if (entry.closed) return false;
    const open = timeToMinutes(entry.open);
    const close = timeToMinutes(entry.close);
    if (open === null || close === null || close <= open) return false;
    return nowMin >= open && nowMin < close;
  }

  if (business.timeSlots && business.timeSlots.open) {
    const open = timeToMinutes(business.timeSlots.open);
    const close = timeToMinutes(business.timeSlots.close);
    if (open === null || close === null || close <= open) return false;
    return nowMin >= open && nowMin < close;
  }

  return false;
}

/**
 * Compute the full live-queue state for a business today.
 * Returns a snapshot used both by REST endpoints and Socket.IO broadcasts so
 * the business dashboard and every customer see the SAME numbers.
 */
async function computeQueueState(businessId) {
  const { start, end } = getTodayRange();

  const [business, rawEntries, completedToday] = await Promise.all([
    Business.findById(businessId).lean(),
    Queue.find({
      business: businessId,
      queueDate: { $gte: start, $lte: end },
      status: { $in: ['waiting', 'called', 'in_service'] },
    })
      .populate('appointment', 'service timeSlot staffName expectedStartTime date styleId styleName styleImage')
      .populate('user', 'name phone')
      .sort({ tokenNumber: 1 })
      .lean(),
    Queue.find({
      business: businessId,
      queueDate: { $gte: start, $lte: end },
      status: 'completed',
      actualDurationMin: { $gt: 0 },
    })
      .select('serviceId staffId actualDurationMin completedAt')
      .sort({ completedAt: -1 })
      .limit(50)
      .lean()
      .catch(() => []),
  ]);

  const activeStaff = business ? activeStaffCount(business) : 1;
  const now = Date.now();
  const actuals = averageActualDurations(completedToday || []);
  const policy = queuePolicyOf(business);
  // Phase 3: same ordering as owner/barber views and call-next.
  const ordered = orderQueue(rawEntries, policy, {
    gracePeriodMin: business?.appointmentSettings?.gracePeriodMin,
  });
  const beingServed = ordered.filter((e) => e.status === 'called' || e.status === 'in_service').length;
  const waitingCount = ordered.filter((e) => e.status === 'waiting').length;
  const currentToken = ordered.find((e) => e.status === 'in_service' || e.status === 'called')?.tokenNumber || null;
  const queuePaused = Boolean(business?.queueSettings?.isPaused);

  const remainingFor = (entry) => {
    let dur = expectedDurationFor(entry, business, actuals);
    const since = entry.status === 'in_service' ? entry.startedAt : entry.status === 'called' ? entry.calledAt : null;
    if (since) {
      const elapsedMin = (now - new Date(since).getTime()) / 60000;
      dur = Math.max(0, dur - elapsedMin);
    }
    return dur;
  };

  const queue = ordered.map((entry, index) => {
    const ahead = ordered.slice(0, index);
    const workload = ahead.reduce((sum, a) => sum + remainingFor(a), 0);
    const peopleAhead = entry.status === 'waiting' ? ahead.length : 0;
    const etaMinutes = entry.status === 'waiting' ? Math.ceil(workload / activeStaff) : 0;
    const label = tokenLabel(business, entry.tokenNumber);
    const phone = entry.phone || entry.user?.phone || '';
    return {
      queueId: entry._id,
      userId: entry.user?._id || null,
      tokenNumber: entry.tokenNumber,
      tokenLabel: label,
      status: entry.status,
      customerName: entry.user?.name || entry.walkInName || '',
      walkInName: entry.walkInName || '',
      service: entry.serviceName || entry.appointment?.service || null,
      serviceName: entry.serviceName || entry.appointment?.service || '',
      styleId: entry.styleId || entry.appointment?.styleId || '',
      styleName: entry.styleName || entry.appointment?.styleName || '',
      styleImage: entry.styleImage || entry.appointment?.styleImage || '',
      style: styleView(entry, entry.appointment),
      staffId: entry.staffId || null,
      staffName: entry.staffName || entry.appointment?.staffName || '',
      phone,
      whatsappLink: whatsappTokenLink({
        phone, businessName: business?.name, label,
        serviceName: entry.serviceName || entry.appointment?.service || '',
        staffName: entry.staffName || entry.appointment?.staffName || '',
      }),
      timeSlot: entry.appointmentTimeSlot || entry.appointment?.timeSlot || null,
      position: index + 1,
      peopleAhead,
      etaMinutes,
      estimatedWaitTime: etaMinutes,
      expectedDurationMin: Math.round(expectedDurationFor(entry, business, actuals)),
      beingServedCount: beingServed,
      waitingCount,
      activeStaff,
      currentToken,
      queuePaused,
      calledAt: entry.calledAt || null,
      startedAt: entry.startedAt || null,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
    };
  });

  return {
    businessId,
    salonName: business?.name || '',
    isOpen: businessIsOpen(business) && !queuePaused,
    queuePaused,
    queueMergePolicy: policy,
    activeStaff,
    waiting: waitingCount,
    beingServed,
    currentToken,
    currentTokenLabel: currentToken ? tokenLabel(business, currentToken) : null,
    queue,
    computedAt: new Date().toISOString(),
  };
}

module.exports = {
  computeQueueState,
  serviceDurationFor,
  activeStaffCount,
  businessIsOpen,
  estimateWaitMinutes,
  averageActualDurations,
  expectedDurationFor,
  DEFAULT_SERVICE_DURATION,
};
