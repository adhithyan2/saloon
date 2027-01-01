const Queue = require('../models/Queue');
const Appointment = require('../models/Appointment');
const Business = require('../models/Business');
const User = require('../models/User');
const { getTodayRange, calculateWaitTime, istDateKey, nowMinutesIST, minutesToTime } = require('../utils/helpers');
const { createQueueEntry } = require('../services/tokenService');
const { snapshotFromService, queueSnapshotFromAppointment } = require('../services/snapshotService');
const { notifyUser, createInAppNotification } = require('../services/notificationService');
const { emitToBusiness, broadcastQueueRefresh } = require('../socket/queueHandler');
const { pickAvailableStaff, staffOffersService } = require('../services/availabilityService');
const CustomerProfile = require('../models/CustomerProfile');
const Product = require('../models/Product');
const Bill = require('../models/Bill');
const Payment = require('../models/Payment');
const Expense = require('../models/Expense');
const { parseMonth, salesReport, monthlyPL } = require('../services/reportService');
const { isLowStock } = require('../services/inventoryService');
const {
  orderQueue, orderWaiting, queuePolicyOf, tokenLabel, decorateEntry,
  normalizePhone, checkQueueEntryAllowed, findOrCreateCustomerProfile,
  claimNextQueueEntry,
} = require('../services/queueService');
const { appointmentDateTimeIST, timeToMinutes } = require('../utils/helpers');
const { rupeesToPaise } = require('../utils/money');
const { recomputeProfileSafe } = require('../services/customerService');
const { loadGuestTracking } = require('../services/trackingService');
const {
  resolveStyleInput, styleSnapshot, styleView, matchServiceForStyle, resolveCustomerPhotoInput,
} = require('../config/haircutStyles');

// Phase 3 late check-in: arrived after slot + grace period.
function lateInfo(appointment, business, now = new Date()) {
  if (!appointment?.date || !appointment?.timeSlot) return { late: false, lateByMin: 0 };
  const slot = appointmentDateTimeIST(appointment.date, appointment.timeSlot);
  if (!slot) return { late: false, lateByMin: 0 };
  const grace = Number(business?.appointmentSettings?.gracePeriodMin ?? 10) || 0;
  const lateByMin = Math.floor((now.getTime() - slot.getTime()) / 60000) - grace;
  return lateByMin > 0 ? { late: true, lateByMin } : { late: false, lateByMin: 0 };
}

// Phase 5: aggregates are recomputed from source records (idempotent),
// never incremented — completing/no-showing twice cannot double-count.
async function bumpProfile(profileId) {
  if (!profileId) return;
  await recomputeProfileSafe(profileId);
}

// Guests have no account: SMS/WhatsApp goes to the booking phone on the
// queue entry. Legacy registered entries keep their user recipient.
function notifyRecipient(queue) {
  if (queue?.user && (queue.user.phone || queue.user._id)) return queue.user;
  const phone = normalizePhone(queue?.phone);
  if (phone) return { phone: `+91${phone}` };
  return queue?.user || null;
}

/**
 * "1 person ahead" notification: after every queue movement, the guest
 * who now has exactly one active entry ahead of them (merge-policy
 * order, today's queue) is notified once per turn — SMS/WhatsApp to
 * their booking phone, plus the live guest-tracking socket event from
 * broadcastQueueRefresh. oneAheadNotifiedAt prevents repeat sends.
 */
async function notifyUpcomingUsers(businessId, businessName, avgServiceTime, limit = 2, businessDoc = null) {
  const { start, end } = getTodayRange();
  const business = businessDoc || await Business.findById(businessId)
    .select('name settings queueSettings appointmentSettings').catch(() => null);
  let rowsQuery = Queue.find({
    business: businessId,
    queueDate: { $gte: start, $lte: end },
    status: { $in: ['waiting', 'called', 'in_service'] },
  });
  if (rowsQuery && typeof rowsQuery.populate === 'function') {
    rowsQuery = rowsQuery.populate('user', 'name email phone phoneVerified');
    if (rowsQuery && typeof rowsQuery.populate === 'function') {
      rowsQuery = rowsQuery.populate('appointment', 'date timeSlot');
    }
  }
  if (rowsQuery && typeof rowsQuery.sort === 'function') rowsQuery = rowsQuery.sort({ tokenNumber: 1 });
  if (rowsQuery && typeof rowsQuery.limit === 'function') rowsQuery = rowsQuery.limit(200);
  const rows = await rowsQuery;
  const ordered = orderQueue(Array.isArray(rows) ? rows : [], queuePolicyOf(business), {
    gracePeriodMin: business?.appointmentSettings?.gracePeriodMin,
  });

  for (const [index, q] of ordered.entries()) {
    if (q.status !== 'waiting' || index !== 1 || q.oneAheadNotifiedAt) continue;
    q.oneAheadNotifiedAt = new Date();
    if (typeof q.save === 'function') await q.save().catch(() => null);
    await notifyUser({
      user: notifyRecipient(q),
      business: businessId,
      queue: q,
      type: 'one_ahead',
      templateData: { businessName },
    });
  }
}


/**
 * Owner dashboard money snapshot (all integer paise, IST boundaries,
 * same sales basis as reports: collected = verified bill payments -
 * refunds; advances are cash-in shown separately; byMethod net =
 * bill payments + advances - refunds for that method).
 */
async function dashboardAmounts(businessId, todayStart, todayEnd) {
  const month = parseMonth({});
  const range = { $gte: month.start, $lte: month.end };
  const [payments, bills, expenses, openDues] = await Promise.all([
    Payment.find({ business: businessId, createdAt: range }).then((r) => r || []),
    Bill.find({ business: businessId, createdAt: range }).then((r) => r || []),
    Expense.find({ business: businessId, date: range }).then((r) => r || []),
    Bill.find({
      business: businessId,
      balanceDuePaise: { $gt: 0 },
      status: { $in: ['draft', 'partial'] },
    }).then((r) => r || []),
  ]);
  // Bills referenced by period payments but created earlier (dues collected).
  const known = new Set(bills.map((b) => String(b._id)));
  const extraIds = [...new Set(payments.map((pay) => pay.bill).filter(Boolean).map(String))]
    .filter((id) => !known.has(id));
  if (extraIds.length) {
    const extra = (await Bill.find({ business: businessId, _id: { $in: extraIds } })) || [];
    bills.push(...extra);
  }

  const today = salesReport({ payments, bills, start: todayStart, end: todayEnd });
  const pl = monthlyPL({ payments, bills, expenses, start: month.start, end: month.end });
  const methodNet = (m) => today.byMethod[m]?.netPaise || 0;
  return {
    today: {
      date: istDateKey(),
      collectedPaise: today.salesCollectedPaise,
      salesCollectedPaise: today.salesCollectedPaise,
      totalCollectedPaise: today.totalCollectedPaise,
      cashPaise: methodNet('cash'),
      upiPaise: methodNet('upi'),
      cardPaise: methodNet('card'),
      otherPaise: methodNet('other'),
      byMethod: today.byMethod,
      billsCount: today.billsCount,
      billedPaise: today.billedPaise,
      refundsPaise: today.refundsPaise,
      advancesReceivedPaise: today.advancesReceivedPaise,
      duesCollectedPaise: today.duesCollectedPaise,
      duesOutstandingPaise: openDues.reduce((sum, b) => sum + (b.balanceDuePaise || 0), 0),
      duesCount: openDues.length,
    },
    month: {
      month: month.month,
      collectedPaise: pl.salesCollectedPaise,
      salesCollectedPaise: pl.salesCollectedPaise,
      totalCollectedPaise: pl.salesCollectedPaise + pl.advancesReceivedPaise,
      billedPaise: pl.billedPaise,
      billsCount: pl.billsCount,
      advancesReceivedPaise: pl.advancesReceivedPaise,
      expensesPaise: pl.expensesPaise,
      profitPaise: pl.profitPaise,
      cashProfitPaise: pl.cashProfitPaise,
    },
  };
}

async function dashboardRegularCustomers(businessId) {
  let query = CustomerProfile.find({ business: businessId, visitCount: { $gt: 0 } });
  if (query && typeof query.sort === 'function') {
    query = query.sort({ visitCount: -1, totalSpendPaise: -1 });
  }
  if (query && typeof query.limit === 'function') query = query.limit(10);
  const rows = (await query) || [];
  return [...rows]
    .sort((a, b) => (b.visitCount || 0) - (a.visitCount || 0)
      || (b.totalSpendPaise || 0) - (a.totalSpendPaise || 0))
    .slice(0, 10)
    .map((c) => ({
      _id: c._id,
      id: c._id,
      name: c.name,
      phone: c.phone || '',
      visitCount: c.visitCount || 0,
      totalSpendPaise: c.totalSpendPaise || 0,
      lastVisitAt: c.lastVisitAt || null,
      tags: c.tags || [],
    }));
}

exports.getDashboard = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) {
      return res.status(404).json({ message: 'Business not found' });
    }

    const { start, end } = getTodayRange();

    const rawQueue = await Queue.find({
      business: business._id,
      queueDate: { $gte: start, $lte: end },
      status: { $ne: 'cancelled' },
    })
      .populate('user', 'name email phone')
      .populate('appointment', 'service timeSlot date styleId styleName styleImage customerPhotoUrl')
      .sort({ tokenNumber: 1 });
    // Phase 3: one shared merge-policy ordering + token labels / WhatsApp.
    const todayQueue = orderQueue(rawQueue, queuePolicyOf(business), {
      gracePeriodMin: business.appointmentSettings?.gracePeriodMin,
    }).map((q) => ({
      ...decorateEntry(q, business),
      service: q.serviceName || q.appointment?.service || null,
      timeSlot: q.appointmentTimeSlot || q.appointment?.timeSlot || null,
    }));

    const countBy = (status) => todayQueue.filter((q) => q.status === status).length;
    const stats = {
      total: todayQueue.length,
      waiting: countBy('waiting'),
      called: countBy('called'),
      inService: countBy('in_service'),
      completed: countBy('completed'),
      skipped: countBy('skipped'),
      noShow: countBy('no_show'),
    };

    const todayAppointments = (await Appointment.find({
      business: business._id,
      date: { $gte: start, $lte: end },
      status: { $in: ['confirmed', 'check_in_requested', 'checked_in'] },
    })
      .populate('user', 'name email phone')
      .sort({ timeSlot: 1 }))
      .map((a) => {
        const plain = typeof a.toObject === 'function' ? a.toObject() : { ...a };
        const late = ['confirmed', 'check_in_requested'].includes(plain.status)
          ? lateInfo(plain, business)
          : { late: Boolean(plain.checkedInLate), lateByMin: plain.lateByMin || 0 };
        return {
          ...plain,
          style: styleView(plain),
          late: late.late,
          lateByMin: late.lateByMin,
          tokenLabel: tokenLabel(business, plain.tokenNumber),
        };
      });

    // Phase 6: low-stock card data (owner dashboard).
    let lowStock = [];
    try {
      const products = (await Product.find({ business: business._id })) || [];
      lowStock = products
        .filter((prod) => isLowStock(prod))
        .map((prod) => ({
          _id: prod._id, name: prod.name, unit: prod.unit,
          stockQty: prod.stockQty, reorderLevel: prod.reorderLevel,
        }));
    } catch { lowStock = []; }

    // Owner money + regulars snapshot; never blocks the live queue view.
    let amounts = null;
    try { amounts = await dashboardAmounts(business._id, start, end); } catch { amounts = null; }
    let regularCustomers = [];
    try { regularCustomers = await dashboardRegularCustomers(business._id); } catch { regularCustomers = []; }

    const nowServing = todayQueue.find((q) => q.status === 'in_service')
      || todayQueue.find((q) => q.status === 'called')
      || null;

    // upcomingAppointments alias: older client builds read that name.
    res.json({
      lowStock,
      business,
      queue: todayQueue,
      stats,
      todayAppointments,
      upcomingAppointments: todayAppointments,
      bookingsToday: todayAppointments,
      bookingsTodayCount: todayAppointments.length,
      amounts,
      // Flat alias of amounts for dashboard money cards.
      money: amounts ? {
        todayCollectedPaise: amounts.today.collectedPaise,
        cashPaise: amounts.today.cashPaise,
        upiPaise: amounts.today.upiPaise,
        duesPaise: amounts.today.duesOutstandingPaise,
        billsCount: amounts.today.billsCount,
        monthCollectedPaise: amounts.month.collectedPaise,
        monthProfitPaise: amounts.month.profitPaise,
      } : null,
      regularCustomers,
      liveQueue: {
        waiting: stats.waiting,
        called: stats.called,
        inService: stats.inService,
        completed: stats.completed,
        total: stats.total,
        queuePaused: Boolean(business.queueSettings?.isPaused),
        nowServingTokenLabel: nowServing?.tokenLabel || null,
      },
      queuePaused: Boolean(business.queueSettings?.isPaused),
      queueMergePolicy: queuePolicyOf(business),
    });
  } catch (error) {
    next(error);
  }
};

exports.callNext = async (req, res, next) => {
  try {
    // Route runs requireBusinessAccess (owner-only). Fall back to owner
    // lookup for direct calls.
    const business = req.business || await Business.findOne({ owner: req.user._id });
    if (!business) {
      return res.status(404).json({ message: 'Business not found' });
    }
    if (business.queueSettings?.isPaused) {
      return res.status(423).json({ message: 'The queue is paused. Resume it to call the next customer.' });
    }

    // Phase 3 atomic claim: concurrent call-next can never claim the same
    // customer (findOneAndUpdate on status waiting -> called). Owner
    // claims salon-wide; barbers have no login.
    const claimed = await claimNextQueueEntry({ business, staffId: null });
    if (!claimed) {
      return res.status(404).json({ message: 'No one in queue' });
    }

    let populated = claimed;
    try {
      populated = await Queue.findById(claimed._id).populate('user', 'name email phone phoneVerified') || claimed;
    } catch { populated = claimed; }

    await notifyUser({
      user: notifyRecipient(populated),
      business,
      queue: populated,
      appointment: populated.appointment,
      type: 'turn_now',
      templateData: {
        businessName: business.name,
        tokenNumber: tokenLabel(business, populated.tokenNumber),
      },
    });
    await notifyUpcomingUsers(business._id, business.name, business.avgServiceTime, 2, business);

    if (business.queueSettings?.noShowTimeoutMin > 0) {
      const timeoutMs = business.queueSettings.noShowTimeoutMin * 60 * 1000;
      setTimeout(async () => {
        try {
          // Called but never started within the timeout = no-show.
          const entry = await Queue.findOneAndUpdate(
            { _id: claimed._id, status: 'called' },
            { $set: { status: 'no_show', noShowAt: new Date() } },
            { new: true }
          );
          if (entry) {
            if (entry.appointment) {
              await Appointment.findByIdAndUpdate(entry.appointment, { status: 'no_show', noShowAt: new Date() });
            }
            await bumpProfile(entry.customerProfile, { noShowCount: 1 });
            await broadcastQueueRefresh(business._id);
          }
        } catch (err) {
          console.error('Auto no-show error:', err.message);
        }
      }, timeoutMs);
    }

    await broadcastQueueRefresh(business._id);
    res.json({ queue: decorateEntry(populated, business) });
  } catch (error) {
    next(error);
  }
};

// Phase 3: server-side queue pause/resume (owner only via route).
exports.setQueuePaused = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) return res.status(404).json({ message: 'Business not found' });
    if (typeof req.body?.paused !== 'boolean') {
      return res.status(400).json({ message: 'paused (boolean) is required' });
    }
    business.queueSettings = {
      ...(business.queueSettings?.toObject ? business.queueSettings.toObject() : business.queueSettings),
      isPaused: req.body.paused,
      pausedAt: req.body.paused ? new Date() : null,
    };
    await business.save();
    await broadcastQueueRefresh(business._id);
    res.json({ queuePaused: business.queueSettings.isPaused, business });
  } catch (error) { next(error); }
};

async function loadOwnedQueueEntry(req, res) {
  // Phase 2: skip/complete routes run requireBusinessAccess + requireOwnQueue
  // first (owner: any entry in own business; barber: own entries only).
  if (req.business && req.queueEntry) {
    return { business: req.business, queue: req.queueEntry };
  }
  const business = await Business.findOne({ owner: req.user._id });
  if (!business) {
    res.status(404).json({ message: 'Business not found' });
    return null;
  }
  const queue = await Queue.findById(req.params.id).populate('user', 'name email phone phoneVerified');
  if (!queue) {
    res.status(404).json({ message: 'Queue entry not found' });
    return null;
  }
  // Phase 0 ownership: a business may only operate its own queue.
  if (String(queue.business) !== String(business._id)) {
    res.status(403).json({ message: 'Not authorized for this queue entry' });
    return null;
  }
  return { business, queue };
}

exports.skipCustomer = async (req, res, next) => {
  try {
    const loaded = await loadOwnedQueueEntry(req, res);
    if (!loaded) return;
    const { business, queue } = loaded;
    if (!['waiting', 'called'].includes(queue.status)) {
      return res.status(400).json({ message: `Cannot skip a ${queue.status} queue entry` });
    }

    queue.status = 'skipped';
    queue.skippedAt = new Date();
    await queue.save();

    if (queue.appointment) {
      await Appointment.findByIdAndUpdate(queue.appointment, { status: 'skipped' });
    }

    await notifyUser({
      user: notifyRecipient(queue),
      business,
      queue,
      appointment: queue.appointment,
      type: 'cancelled',
      templateData: {
        businessName: business.name || 'the business',
        tokenNumber: tokenLabel(business, queue.tokenNumber),
      },
    });
    await notifyUpcomingUsers(business._id, business.name, business.avgServiceTime, 2, business);
    await broadcastQueueRefresh(business._id);

    res.json({ queue: decorateEntry(queue, business) });
  } catch (error) {
    next(error);
  }
};

// Phase 3: start service (waiting/called -> in_service). Owner any entry,
// barber own only (requireOwnQueue on the route).
exports.startService = async (req, res, next) => {
  try {
    const loaded = await loadOwnedQueueEntry(req, res);
    if (!loaded) return;
    const { business, queue } = loaded;
    if (!['waiting', 'called'].includes(queue.status)) {
      return res.status(400).json({ message: `Cannot start service for a ${queue.status} queue entry` });
    }
    queue.status = 'in_service';
    queue.startedAt = new Date();
    if (!queue.calledAt) queue.calledAt = queue.startedAt;
    await queue.save();
    await broadcastQueueRefresh(business._id);
    res.json({ queue: decorateEntry(queue, business) });
  } catch (error) { next(error); }
};

// Phase 3: skipped / no-show entry returns to waiting (same token, end of
// the policy order by arrival is preserved via token; requeueCount tracks
// how often this happened). Pause/caps still apply, daily cap does not
// (the token was already issued today).
exports.requeueCustomer = async (req, res, next) => {
  try {
    const loaded = await loadOwnedQueueEntry(req, res);
    if (!loaded) return;
    const { business, queue } = loaded;
    if (!['skipped', 'no_show'].includes(queue.status)) {
      return res.status(400).json({ message: `Cannot requeue a ${queue.status} queue entry` });
    }
    const gate = await checkQueueEntryAllowed({
      business,
      identity: { user: queue.user?._id || queue.user, phone: queue.phone, customerProfile: queue.customerProfile },
      skipDailyCap: true,
    });
    if (!gate.ok) return res.status(gate.status).json({ message: gate.message });
    queue.status = 'waiting';
    queue.calledAt = undefined;
    queue.startedAt = null;
    queue.skippedAt = null;
    queue.noShowAt = null;
    queue.requeueCount = (queue.requeueCount || 0) + 1;
    queue.oneAheadNotifiedAt = null;
    await queue.save();
    if (queue.appointment) {
      await Appointment.findByIdAndUpdate(queue.appointment, { status: 'checked_in', noShowAt: null });
    }
    await notifyUpcomingUsers(business._id, business.name, business.avgServiceTime, 2, business);
    await broadcastQueueRefresh(business._id);
    res.json({ queue: decorateEntry(queue, business) });
  } catch (error) { next(error); }
};

// Phase 3: queue-level no-show (waiting/called -> no_show), distinct from
// skip so reports/profile noShowCount stay meaningful.
exports.markQueueNoShow = async (req, res, next) => {
  try {
    const loaded = await loadOwnedQueueEntry(req, res);
    if (!loaded) return;
    const { business, queue } = loaded;
    if (!['waiting', 'called'].includes(queue.status)) {
      return res.status(400).json({ message: `Cannot mark a ${queue.status} queue entry as no-show` });
    }
    queue.status = 'no_show';
    queue.noShowAt = new Date();
    await queue.save();
    if (queue.appointment) {
      await Appointment.findByIdAndUpdate(queue.appointment, { status: 'no_show', noShowAt: queue.noShowAt });
    }
    await bumpProfile(queue.customerProfile, { noShowCount: 1 });
    await notifyUser({
      user: notifyRecipient(queue),
      business,
      queue,
      appointment: queue.appointment,
      type: 'cancelled',
      templateData: {
        businessName: business.name || 'the business',
        tokenNumber: tokenLabel(business, queue.tokenNumber),
      },
    });
    await notifyUpcomingUsers(business._id, business.name, business.avgServiceTime, 2, business);
    await broadcastQueueRefresh(business._id);
    res.json({ queue: decorateEntry(queue, business) });
  } catch (error) { next(error); }
};

exports.completeAppointment = async (req, res, next) => {
  try {
    const loaded = await loadOwnedQueueEntry(req, res);
    if (!loaded) return;
    const { business, queue } = loaded;
    if (!['waiting', 'called', 'in_service'].includes(queue.status)) {
      return res.status(400).json({ message: `Cannot complete a ${queue.status} queue entry` });
    }

    // Phase 0: CompleteModal paid/unpaid decision persists on the queue
    // entry (walk-ins included) and mirrors onto the linked appointment.
    const { paid, amount, method } = req.body || {};
    queue.status = 'completed';
    queue.completedAt = new Date();
    // Phase 3 actual duration (feeds ETA). Legacy complete-from-waiting
    // without a start/call time records null rather than inventing a time.
    // No bill is created here — billing is Phase 4 (Queue.bill stays ready).
    const serviceStart = queue.startedAt || queue.calledAt;
    queue.actualDurationMin = serviceStart
      ? Math.max(0, Math.round(((queue.completedAt - new Date(serviceStart)) / 60000) * 10) / 10)
      : null;
    if (typeof paid === 'boolean') {
      queue.paymentStatus = paid ? 'paid' : 'unpaid';
      queue.paymentMethod = String(method || (paid ? 'pay_at_salon' : '')).trim();
      queue.paidAt = paid ? new Date() : undefined;
    }
    await queue.save();

    let appointment = null;
    if (queue.appointment) {
      appointment = await Appointment.findById(queue.appointment);
      if (appointment) {
        appointment.status = 'completed';
        if (typeof paid === 'boolean') {
          if (paid) {
            appointment.paymentStatus = 'paid';
            if (amount !== undefined && Number(amount) >= 0) appointment.amount = Number(amount);
            appointment.paymentMethod = queue.paymentMethod;
            appointment.paidAt = queue.paidAt;
          } else if (appointment.paymentStatus !== 'paid') {
            appointment.paymentStatus = 'unpaid';
          }
        }
        await appointment.save();
      }
    }

    await bumpProfile(queue.customerProfile, { visitCount: 1 }, { lastVisitAt: queue.completedAt });
    await notifyUser({
      user: notifyRecipient(queue),
      business,
      queue,
      appointment: queue.appointment,
      type: 'completed',
      templateData: {
        businessName: business.name || 'the business',
      },
    });
    await notifyUpcomingUsers(business._id, business.name, business.avgServiceTime, 2, business);
    await broadcastQueueRefresh(business._id);

    res.json({ queue: decorateEntry(queue, business), appointment });
  } catch (error) {
    next(error);
  }
};

exports.addWalkIn = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) {
      return res.status(404).json({ message: 'Business not found' });
    }

    // Phase 3 walk-in v2: phone/service/barber/price + customer-profile
    // link. Old clients sending only { name } keep working unchanged.
    // Optional styleId (haircut-style catalogue) is validated and
    // snapshotted onto the queue entry, same as guest booking; with no
    // serviceId the style's matched salon service is used.
    const { name, phone, serviceId, staffId, price, pricePaise } = req.body || {};
    const styleCheck = resolveStyleInput(req.body || {});
    if (styleCheck.error) return res.status(400).json({ message: styleCheck.error });
    const style = styleCheck.style;
    const photoCheck = resolveCustomerPhotoInput(req.body || {});
    if (photoCheck.error) return res.status(400).json({ message: photoCheck.error });
    const walkInName = String(name || '').trim() || 'Walk-in';
    let normalizedPhone = '';
    if (phone !== undefined && String(phone).trim() !== '') {
      normalizedPhone = normalizePhone(phone);
      if (!normalizedPhone) {
        return res.status(400).json({ message: 'Phone number looks invalid' });
      }
    }
    let walkInService = null;
    if (serviceId) {
      walkInService = (business.services || []).find((sv) => String(sv._id) === String(serviceId)) || null;
      if (!walkInService) return res.status(400).json({ message: 'Service not found for this business' });
      if (walkInService.isAvailable === false) return res.status(400).json({ message: 'This service is not available' });
    } else if (style) {
      walkInService = matchServiceForStyle(style, business.services || []);
    }
    // Barber: explicit staffId, 'any' (least-loaded qualified barber), or
    // omitted (unassigned — owner routes later, legacy behaviour).
    let barber = null;
    const { start, end } = getTodayRange();
    if (staffId && staffId !== 'any') {
      barber = (business.staff || []).find((m) => String(m._id) === String(staffId)) || null;
      if (!barber) return res.status(400).json({ message: 'Selected barber not found' });
      if (barber.isActive === false) return res.status(400).json({ message: 'This barber is not available' });
      if (walkInService && !staffOffersService(barber, walkInService._id)) {
        return res.status(400).json({ message: `${barber.name} does not offer this service` });
      }
    } else if (staffId === 'any') {
      const qualified = (business.staff || []).filter(
        (m) => m.isActive !== false && (!walkInService || staffOffersService(m, walkInService._id))
      );
      if (qualified.length === 0) {
        return res.status(400).json({ message: 'No barber offers this service' });
      }
      const activeRows = await Queue.find({
        business: business._id,
        queueDate: { $gte: start, $lte: end },
        status: { $in: ['waiting', 'called', 'in_service'] },
      }).select('staffId');
      const load = new Map(qualified.map((m) => [String(m._id), 0]));
      for (const row of activeRows || []) {
        if (row.staffId && load.has(String(row.staffId))) load.set(String(row.staffId), load.get(String(row.staffId)) + 1);
      }
      barber = [...qualified].sort(
        (a, b) => load.get(String(a._id)) - load.get(String(b._id)) || String(a.name).localeCompare(String(b.name))
      )[0];
    }
    // Price override (rupees `price` or integer `pricePaise`); default is
    // the service snapshot price.
    let priceOverridePaise;
    if (pricePaise !== undefined) {
      if (!Number.isInteger(Number(pricePaise)) || Number(pricePaise) < 0) {
        return res.status(400).json({ message: 'pricePaise must be a non-negative integer' });
      }
      priceOverridePaise = Number(pricePaise);
    } else if (price !== undefined) {
      if (!Number.isFinite(Number(price)) || Number(price) < 0 || Number(price) > 100000) {
        return res.status(400).json({ message: 'Price must be between 0 and 100000' });
      }
      priceOverridePaise = rupeesToPaise(price);
    }

    const profile = normalizedPhone
      ? await findOrCreateCustomerProfile({ businessId: business._id, name: walkInName, phone: normalizedPhone })
      : null;

    const gate = await checkQueueEntryAllowed({
      business,
      identity: { phone: normalizedPhone, customerProfile: profile?._id },
    });
    if (!gate.ok) return res.status(gate.status).json({ message: gate.message });

    const waitingCount = await Queue.countDocuments({
      business: business._id,
      queueDate: { $gte: start, $lte: end },
      status: { $in: ['waiting', 'called', 'in_service'] },
    });

    const snapshot = walkInService
      ? (({ priceSnapshot, ...rest }) => rest)(snapshotFromService(walkInService))
      : {};
    if (priceOverridePaise !== undefined) snapshot.priceSnapshotPaise = priceOverridePaise;

    const { queue } = await createQueueEntry({
      business: business._id,
      walkInName,
      phone: normalizedPhone,
      customerProfile: profile?._id || null,
      source: 'walkin',
      ...snapshot,
      ...styleSnapshot(style),
      customerPhotoUrl: photoCheck.customerPhotoUrl,
      staffId: barber?._id || null,
      staffName: barber?.name || '',
      queueDate: start,
      status: 'waiting',
      position: waitingCount + 1,
      estimatedWaitTime: calculateWaitTime(waitingCount, business.avgServiceTime),
    });

    await broadcastQueueRefresh(business._id);
    const tracking = normalizedPhone
      ? await loadGuestTracking(queue._id, normalizedPhone).catch(() => null)
      : null;
    res.status(201).json({
      queue: decorateEntry(queue, business),
      style: styleView(queue),
      tracking,
      aheadCount: tracking?.aheadCount ?? waitingCount,
      trackingUrl: normalizedPhone ? `/track/${queue._id}?phone=${normalizedPhone}` : null,
      customer: profile ? {
        profileId: profile._id,
        name: profile.name,
        phone: normalizedPhone,
        isRegular: (profile.visitCount || 0) > 0,
        visitCount: profile.visitCount || 0,
      } : null,
    });
  } catch (error) {
    next(error);
  }
};

exports.approveCheckin = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) {
      return res.status(404).json({ message: 'Business not found' });
    }

    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) {
      return res.status(404).json({ message: 'Appointment not found' });
    }

    if (appointment.business.toString() !== business._id.toString()) {
      return res.status(403).json({ message: 'This appointment does not belong to your business' });
    }

    if (appointment.status === 'cancelled') {
      return res.status(400).json({ message: 'Cannot approve a cancelled appointment' });
    }
    if (appointment.status === 'completed') {
      return res.status(400).json({ message: 'Appointment already completed' });
    }
    if (appointment.status === 'skipped') {
      return res.status(400).json({ message: 'Appointment was skipped' });
    }
    if (appointment.status === 'no_show') {
      return res.status(400).json({ message: 'Appointment was marked as no-show' });
    }
    if (appointment.status === 'checked_in') {
      const existingQueue = await Queue.findOne({ appointment: appointment._id });
      if (existingQueue) {
        return res.status(400).json({ message: 'Customer is already in the queue' });
      }
    }
    if (appointment.status !== 'check_in_requested' && appointment.status !== 'confirmed') {
      return res.status(400).json({ message: 'Cannot approve check-in for appointment in status: ' + appointment.status });
    }

    const existingQueue = await Queue.findOne({ appointment: appointment._id });
    if (existingQueue) {
      return res.status(400).json({ message: 'Customer already has a queue entry' });
    }

    const { start, end } = getTodayRange();

    const waitingCount = await Queue.countDocuments({
      business: business._id,
      queueDate: { $gte: start, $lte: end },
      status: { $in: ['waiting', 'called', 'in_service'] },
    });

    // Phase 3: pause/caps gate + customer-profile link + late flag.
    const customerUser = await User.findById(appointment.user).select('name phone');
    const profile = await findOrCreateCustomerProfile({
      businessId: business._id,
      name: appointment.customerName || customerUser?.name || '',
      phone: appointment.customerPhone || customerUser?.phone || '',
      userId: appointment.user,
    });
    const gate = await checkQueueEntryAllowed({
      business,
      identity: {
        user: appointment.user,
        phone: appointment.customerPhone || customerUser?.phone || '',
        customerProfile: profile?._id || appointment.customerProfile,
      },
    });
    if (!gate.ok) return res.status(gate.status).json({ message: gate.message });
    const late = lateInfo(appointment, business);

    // Phase 2: legacy bookings without a barber get one auto-assigned at
    // check-in (least-booked free qualified barber). If none is free the
    // customer still enters the queue unassigned for the owner to route.
    if (!appointment.staffId) {
      const serviceDoc = (business.services || []).find(
        (sv) => (appointment.serviceId && String(sv._id) === String(appointment.serviceId))
          || String(sv.name).trim().toLowerCase() === String(appointment.service || '').trim().toLowerCase()
      ) || null;
      const picked = await pickAvailableStaff(business, istDateKey(), minutesToTime(Math.min(nowMinutesIST() + 1, 1439)), {
        serviceDoc,
        serviceId: serviceDoc?._id,
        serviceDuration: appointment.durationSnapshot || serviceDoc?.duration,
        excludeAppointmentId: appointment._id,
      }).catch(() => null);
      if (picked) {
        appointment.staffId = picked._id;
        appointment.staffName = picked.name;
      }
    }

    // Phase 0: fresh atomic token at queue entry; never reuse a booking-time
    // number (bookings no longer mint tokens at all).
    const { queue, tokenNumber } = await createQueueEntry({
      business: business._id,
      user: appointment.user,
      appointment: appointment._id,
      ...queueSnapshotFromAppointment(appointment),
      customerProfile: profile?._id || appointment.customerProfile || null,
      checkedInLate: late.late,
      lateByMin: late.lateByMin,
      queueDate: start,
      status: 'waiting',
      position: waitingCount + 1,
      estimatedWaitTime: calculateWaitTime(waitingCount, business.avgServiceTime),
    });

    appointment.status = 'checked_in';
    appointment.tokenNumber = tokenNumber;
    appointment.checkedInAt = new Date();
    appointment.checkedInLate = late.late;
    appointment.lateByMin = late.lateByMin;
    if (profile && !appointment.customerProfile) appointment.customerProfile = profile._id;
    await appointment.save();

    const customer = customerUser;

    await notifyUser({
      user: customer || { _id: appointment.user },
      business,
      queue,
      appointment: appointment._id,
      type: 'appointment_checked_in',
      templateData: {
        businessName: business.name,
        tokenNumber: tokenLabel(business, queue.tokenNumber),
        peopleAhead: waitingCount,
        waitTime: calculateWaitTime(waitingCount, business.avgServiceTime),
        late: late.late,
      },
    });

    await broadcastQueueRefresh(business._id);

    res.json({ appointment, queue: decorateEntry(queue, business), late });
  } catch (error) {
    next(error);
  }
};

exports.rejectCheckin = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) {
      return res.status(404).json({ message: 'Business not found' });
    }

    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) {
      return res.status(404).json({ message: 'Appointment not found' });
    }

    if (appointment.business.toString() !== business._id.toString()) {
      return res.status(403).json({ message: 'This appointment does not belong to your business' });
    }

    if (appointment.status !== 'check_in_requested') {
      return res.status(400).json({ message: 'No pending check-in request for this appointment' });
    }

    appointment.status = 'confirmed';
    appointment.checkInRequestedAt = undefined;
    await appointment.save();

    const customer = await User.findById(appointment.user).select('name');

    await createInAppNotification({
      user: { _id: appointment.user },
      title: 'Check-in request declined',
      message: `Your check-in request at ${business.name} was declined. Please try again when you arrive.`,
      type: 'appointment',
      data: {
        business: business._id,
        appointment: appointment._id,
        type: 'check_in_rejected',
      },
    });

    emitToBusiness(business._id, 'queue-refresh', { refresh: true, timestamp: new Date() });

    res.json({ appointment, message: 'Check-in request rejected' });
  } catch (error) {
    next(error);
  }
};

exports.getProfile = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) {
      return res.status(404).json({ message: 'Business not found' });
    }
    res.json({ business });
  } catch (error) {
    next(error);
  }
};

exports.createOrUpdateProfile = async (req, res, next) => {
  try {
    const { name, description, address, city, state, pincode, website, logo, coverImage, phone, email, services, timeSlots, openingHours, avgServiceTime, location, queueSettings, payments, facilities, gallery, staff, appointmentSettings, settings } = req.body;
    const settingsCheck = validateSettingsPayload(settings);
    if (settingsCheck.error) return res.status(400).json({ message: settingsCheck.error });
    const queueSettingsCheck = validateQueueSettingsPayload(queueSettings);
    if (queueSettingsCheck.error) return res.status(400).json({ message: queueSettingsCheck.error });
    // Phase 1: wholesale array replace must pass the same ranges as CRUD.
    if (services !== undefined) {
      if (!Array.isArray(services)) return res.status(400).json({ message: 'services must be an array' });
      for (const sv of services) { const c = validateServicePayload(sv || {}); if (c.error) return res.status(400).json({ message: c.error }); }
    }
    if (staff !== undefined && !Array.isArray(staff)) return res.status(400).json({ message: 'staff must be an array' });

    const derivedTimeSlots = Array.isArray(openingHours) && openingHours.length > 0
      ? (() => {
          const firstOpen = openingHours.find((h) => h && !h.closed && h.open && h.close);
          return firstOpen ? { open: firstOpen.open, close: firstOpen.close, interval: timeSlots?.interval || 30 } : undefined;
        })()
      : undefined;

    let business = await Business.findOne({ owner: req.user._id });
    if (staff !== undefined) {
      const shim = { services: (services || business?.services || []) };
      for (const member of staff) { const c = validateStaffPayload(shim, member || {}); if (c.error) return res.status(400).json({ message: c.error }); }
    }

    if (business) {
      business.name = name || business.name;
      business.description = description ?? business.description;
      business.address = address ?? business.address;
      business.city = city ?? business.city;
      business.state = state ?? business.state;
      business.pincode = pincode ?? business.pincode;
      business.website = website ?? business.website;
      business.logo = logo ?? business.logo;
      business.coverImage = coverImage ?? business.coverImage;
      business.phone = phone ?? business.phone;
      business.email = email ?? business.email;
      business.avgServiceTime = avgServiceTime ?? business.avgServiceTime;
      if (services) business.services = services;
      if (timeSlots) business.timeSlots = timeSlots;
      if (derivedTimeSlots) business.timeSlots = { ...business.timeSlots, ...derivedTimeSlots };
      if (openingHours) business.openingHours = openingHours;
      if (location) business.location = location;
      if (queueSettingsCheck.value) business.queueSettings = { ...(business.queueSettings?.toObject ? business.queueSettings.toObject() : business.queueSettings), ...queueSettingsCheck.value };
      if (payments) business.payments = { ...business.payments, ...payments };
      if (facilities) business.facilities = facilities;
      if (gallery) business.gallery = gallery;
      if (staff) business.staff = staff;
      if (appointmentSettings) business.appointmentSettings = { ...business.appointmentSettings, ...appointmentSettings };
      if (settingsCheck.value) business.settings = { ...(business.settings?.toObject ? business.settings.toObject() : business.settings), ...settingsCheck.value };
      await business.save();
      return res.json({ business, message: 'Business updated' });
    }

    business = await Business.create({
      owner: req.user._id,
      name, description, address, city, state, pincode, website, logo, coverImage, phone, email,
      services: services || [],
      timeSlots: timeSlots || derivedTimeSlots || { open: '09:00', close: '17:00', interval: 30 },
      openingHours: openingHours || [],
      avgServiceTime: avgServiceTime || 5,
      location: location || { type: 'Point', coordinates: [0, 0] },
      queueSettings: queueSettingsCheck.value || { tokenPrefix: 'Q', maxDailyTokens: 100, autoAssignToken: true, maxQueuePerCustomer: 1 },
      payments: payments || { requirePayment: false, advanceAmount: 0, paymentMode: 'both', upiId: '', paymentQr: '' },
      facilities: facilities || [],
      gallery: gallery || [],
      staff: staff || [],
      appointmentSettings: appointmentSettings || {},
      settings: settingsCheck.value || {},
    });

    res.status(201).json({ business, message: 'Business created' });
  } catch (error) {
    next(error);
  }
};


// ---------------------------------------------------------------------------
// Phase 0: service / staff subdocument CRUD (the Profile UI already called
// these; the endpoints and client methods did not exist). Each returns the
// full updated business so the UI refresh path keeps working.
// ---------------------------------------------------------------------------

// Phase 1 hardening ranges (shared by subdocument CRUD + profile replace).
const SERVICE_LIMITS = { nameMax: 120, priceMax: 100000, durationMin: 5, durationMax: 480, descriptionMax: 500 };
const STAFF_LIMITS = { nameMax: 80, roleMax: 50 };
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const PHONE_RE = /^[+0-9][0-9\s-]{5,19}$/;
const DAY_KEYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

function validateServicePayload(body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name) return { error: 'Service name is required' };
    if (name.length > SERVICE_LIMITS.nameMax) return { error: `Service name must be at most ${SERVICE_LIMITS.nameMax} characters` };
    out.name = name;
  }
  if (body.price !== undefined) {
    const price = Number(body.price);
    if (!Number.isFinite(price) || price < 0 || price > SERVICE_LIMITS.priceMax) {
      return { error: `Price must be between 0 and ${SERVICE_LIMITS.priceMax}` };
    }
    out.price = price;
  }
  if (body.duration !== undefined) {
    const duration = Number(body.duration);
    if (!Number.isInteger(duration) || duration < SERVICE_LIMITS.durationMin || duration > SERVICE_LIMITS.durationMax) {
      return { error: `Duration must be a whole number of minutes between ${SERVICE_LIMITS.durationMin} and ${SERVICE_LIMITS.durationMax}` };
    }
    out.duration = duration;
  }
  if (body.description !== undefined) {
    const description = String(body.description || '');
    if (description.length > SERVICE_LIMITS.descriptionMax) return { error: `Description must be at most ${SERVICE_LIMITS.descriptionMax} characters` };
    out.description = description;
  }
  if (body.isAvailable !== undefined) out.isAvailable = Boolean(body.isAvailable);
  return { value: out };
}

exports.addService = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) return res.status(404).json({ message: 'Business not found' });
    const { value, error } = validateServicePayload(req.body || {});
    if (error) return res.status(400).json({ message: error });
    business.services.push(value);
    await business.save();
    res.status(201).json({ business, service: business.services[business.services.length - 1] });
  } catch (error) { next(error); }
};

exports.updateService = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) return res.status(404).json({ message: 'Business not found' });
    const service = business.services.id(req.params.id);
    if (!service) return res.status(404).json({ message: 'Service not found' });
    const { value, error } = validateServicePayload(req.body || {}, { partial: true });
    if (error) return res.status(400).json({ message: error });
    Object.assign(service, value);
    await business.save();
    res.json({ business, service });
  } catch (error) { next(error); }
};

exports.deleteService = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) return res.status(404).json({ message: 'Business not found' });
    const service = business.services.id(req.params.id);
    if (!service) return res.status(404).json({ message: 'Service not found' });
    business.services.pull(req.params.id);
    // Keep staff assignments consistent (UI promises this cascade).
    for (const member of business.staff || []) {
      member.services = (member.services || []).filter((id) => String(id) !== String(req.params.id));
    }
    await business.save();
    res.json({ business });
  } catch (error) { next(error); }
};

function validateAvailability(availability) {
  if (availability == null || typeof availability !== 'object' || Array.isArray(availability)) {
    return { error: 'Availability must be an object keyed by day' };
  }
  const out = {};
  for (const [day, cfg] of Object.entries(availability)) {
    if (!DAY_KEYS.includes(day)) return { error: `Unknown availability day: ${day}` };
    if (!cfg || typeof cfg !== 'object') return { error: `Availability for ${day} must be an object` };
    const dayOut = {};
    for (const field of ['open', 'close', 'breakStart', 'breakEnd']) {
      if (cfg[field] !== undefined && cfg[field] !== '') {
        if (!TIME_RE.test(String(cfg[field]))) return { error: `${day}.${field} must be HH:MM (24h)` };
        dayOut[field] = String(cfg[field]);
      } else if (cfg[field] === '') {
        dayOut[field] = '';
      }
    }
    if (cfg.off !== undefined) dayOut.off = Boolean(cfg.off);
    if (!dayOut.off && dayOut.open && dayOut.close && dayOut.open >= dayOut.close) {
      return { error: `${day}: close must be after open` };
    }
    if (dayOut.breakStart && dayOut.breakEnd && dayOut.breakStart >= dayOut.breakEnd) {
      return { error: `${day}: break end must be after break start` };
    }
    out[day] = dayOut;
  }
  return { value: out };
}

function validateStaffPayload(business, body, { partial = false } = {}) {
  const out = {};
  if (!partial || body.name !== undefined) {
    const name = String(body.name || '').trim();
    if (!name) return { error: 'Staff name is required' };
    if (name.length > STAFF_LIMITS.nameMax) return { error: `Staff name must be at most ${STAFF_LIMITS.nameMax} characters` };
    out.name = name;
  }
  if (body.role !== undefined) {
    const role = String(body.role || '').trim();
    if (role.length > STAFF_LIMITS.roleMax) return { error: `Role must be at most ${STAFF_LIMITS.roleMax} characters` };
    out.role = role;
  }
  if (body.phone !== undefined) {
    const phone = String(body.phone || '').trim();
    if (phone && !PHONE_RE.test(phone)) return { error: 'Phone number looks invalid' };
    out.phone = phone;
  }
  if (body.image !== undefined) out.image = String(body.image || '');
  if (body.commissionPercent !== undefined) {
    if (body.commissionPercent === null || body.commissionPercent === '') {
      out.commissionPercent = null;
    } else {
      const pct = Number(body.commissionPercent);
      if (!Number.isFinite(pct) || pct < 0 || pct > 100) return { error: 'Commission percent must be 0-100' };
      out.commissionPercent = pct;
    }
  }
  if (body.isActive !== undefined) out.isActive = Boolean(body.isActive);
  if (body.services !== undefined) {
    if (!Array.isArray(body.services)) return { error: 'services must be an array of service ids' };
    const validIds = new Set((business.services || []).map((sv) => String(sv._id)));
    const unknown = body.services.map(String).filter((id) => !validIds.has(id));
    if (unknown.length) return { error: 'One or more service ids do not belong to this business' };
    out.services = body.services.map(String);
  }
  if (body.holidays !== undefined) {
    if (!Array.isArray(body.holidays)) return { error: 'holidays must be an array of YYYY-MM-DD dates' };
    const days = [];
    for (const h of body.holidays) {
      const key = String(h || '').trim().slice(0, 10);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key) || Number.isNaN(Date.parse(`${key}T00:00:00Z`))) {
        return { error: `Invalid holiday date: ${h}` };
      }
      if (!days.includes(key)) days.push(key);
    }
    out.holidays = days.sort();
  }
  if (body.availability !== undefined) {
    const { value, error } = validateAvailability(body.availability);
    if (error) return { error };
    out.availability = value;
  }
  return { value: out };
}

// Phase 1: salon settings validation for profile create/update.
function validateSettingsPayload(body) {
  if (body == null) return { value: undefined };
  if (typeof body !== 'object' || Array.isArray(body)) return { error: 'settings must be an object' };
  const out = {};
  if (body.timezone !== undefined) {
    const tz = String(body.timezone || '').trim();
    try { Intl.DateTimeFormat('en-US', { timeZone: tz }); } catch { return { error: 'settings.timezone must be a valid IANA timezone' }; }
    out.timezone = tz;
  }
  for (const field of ['taxPercent', 'commissionPercent']) {
    if (body[field] !== undefined) {
      const v = Number(body[field]);
      if (!Number.isFinite(v) || v < 0 || v > 100) return { error: `settings.${field} must be between 0 and 100` };
      out[field] = v;
    }
  }
  for (const field of ['invoicePrefix', 'tokenPrefix']) {
    if (body[field] !== undefined) {
      const v = String(body[field] || '').trim();
      if (!/^[A-Za-z0-9/-]{0,12}$/.test(v)) return { error: `settings.${field} may contain only letters, numbers, / and - (max 12)` };
      out[field] = v;
    }
  }
  if (body.queueMergePolicy !== undefined) {
    if (!['token_order', 'appointment_priority', 'barber_fairness'].includes(body.queueMergePolicy)) {
      return { error: 'settings.queueMergePolicy is invalid' };
    }
    out.queueMergePolicy = body.queueMergePolicy;
  }
  return { value: out };
}

// Phase 3 queue-settings validation (pause/caps/token prefix/no-show timeout).
function validateQueueSettingsPayload(body) {
  if (body == null) return { value: undefined };
  if (typeof body !== 'object' || Array.isArray(body)) return { error: 'queueSettings must be an object' };
  const out = {};
  if (body.tokenPrefix !== undefined) {
    const v = String(body.tokenPrefix || '').trim();
    if (!/^[A-Za-z0-9/-]{0,12}$/.test(v)) return { error: 'queueSettings.tokenPrefix may contain only letters, numbers, / and - (max 12)' };
    out.tokenPrefix = v;
  }
  for (const [field, max] of [['maxDailyTokens', 10000], ['maxQueuePerCustomer', 20], ['noShowTimeoutMin', 240]]) {
    if (body[field] !== undefined) {
      const v = Number(body[field]);
      if (!Number.isInteger(v) || v < 0 || v > max) return { error: `queueSettings.${field} must be a whole number between 0 and ${max}` };
      out[field] = v;
    }
  }
  if (body.autoAssignToken !== undefined) out.autoAssignToken = Boolean(body.autoAssignToken);
  if (body.isPaused !== undefined) {
    out.isPaused = Boolean(body.isPaused);
    out.pausedAt = out.isPaused ? new Date() : null;
  }
  return { value: out };
}

exports.addStaff = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) return res.status(404).json({ message: 'Business not found' });
    const { value, error } = validateStaffPayload(business, req.body || {});
    if (error) return res.status(400).json({ message: error });
    business.staff.push(value);
    await business.save();
    res.status(201).json({ business, staff: business.staff[business.staff.length - 1] });
  } catch (error) { next(error); }
};

exports.updateStaff = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) return res.status(404).json({ message: 'Business not found' });
    const member = business.staff.id(req.params.id);
    if (!member) return res.status(404).json({ message: 'Staff member not found' });
    const { value, error } = validateStaffPayload(business, req.body || {}, { partial: true });
    if (error) return res.status(400).json({ message: error });
    Object.assign(member, value);
    await business.save();
    res.json({ business, staff: member });
  } catch (error) { next(error); }
};

exports.deleteStaff = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) return res.status(404).json({ message: 'Business not found' });
    const member = business.staff.id(req.params.id);
    if (!member) return res.status(404).json({ message: 'Staff member not found' });
    business.staff.pull(req.params.id);
    await business.save();
    // Phase 2: a removed barber's login is deactivated (history kept).
    // Guarded on a live connection: even if this write is skipped, the
    // permission middleware blocks a login whose staff member is gone.
    if (User.db && User.db.readyState === 1) await User.updateMany(
      { business: business._id, staffId: req.params.id, role: 'staff' },
      { $set: { isActive: false } }
    );
    res.json({ business });
  } catch (error) { next(error); }
};

// Business-side check-in from the Queue page: same effect as approving a
// check-in request (fresh atomic token at queue entry).
exports.checkInAppointment = async (req, res, next) => {
  req.params.id = req.params.id;
  return exports.approveCheckin(req, res, next);
};

exports.markNoShow = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) return res.status(404).json({ message: 'Business not found' });
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) return res.status(404).json({ message: 'Appointment not found' });
    if (String(appointment.business) !== String(business._id)) {
      return res.status(403).json({ message: 'This appointment does not belong to your business' });
    }
    if (['completed', 'cancelled', 'no_show'].includes(appointment.status)) {
      return res.status(400).json({ message: `Cannot mark a ${appointment.status} appointment as no-show` });
    }
    const serving = await Queue.findOne({ appointment: appointment._id, status: 'in_service' });
    if (serving) {
      return res.status(400).json({ message: 'Customer is already in service' });
    }
    appointment.status = 'no_show';
    appointment.noShowAt = new Date();
    await appointment.save();
    await Queue.updateMany(
      { appointment: appointment._id, status: { $in: ['waiting', 'called'] } },
      { status: 'no_show', noShowAt: appointment.noShowAt }
    );
    const profile = appointment.customerProfile
      ? { _id: appointment.customerProfile }
      : await findOrCreateCustomerProfile({
        businessId: business._id,
        name: appointment.customerName || '',
        phone: appointment.customerPhone || '',
        userId: appointment.user,
      });
    await bumpProfile(profile?._id, { noShowCount: 1 });
    const customer = await User.findById(appointment.user).select('name email phone phoneVerified');
    await notifyUser({
      user: customer,
      business,
      appointment: appointment._id,
      type: 'cancelled',
      templateData: {
        businessName: business.name || 'the business',
        tokenNumber: tokenLabel(business, appointment.tokenNumber) || '',
      },
    });
    await broadcastQueueRefresh(business._id);
    res.json({ appointment, message: 'Marked as no-show' });
  } catch (error) { next(error); }
};


exports.__test = { validateServicePayload, validateStaffPayload, validateSettingsPayload, validateAvailability, validateQueueSettingsPayload, lateInfo };
