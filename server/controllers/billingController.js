const Bill = require('../models/Bill');
const Payment = require('../models/Payment');
const Queue = require('../models/Queue');
const Appointment = require('../models/Appointment');
const CustomerProfile = require('../models/CustomerProfile');
const { getTodayRange, dayRangeForDateKey, istDateKey } = require('../utils/helpers');
const { rupeesToPaise } = require('../utils/money');
const { findOrCreateCustomerProfile, normalizePhone, decorateEntry } = require('../services/queueService');
const { notifyUser } = require('../services/notificationService');
const { recomputeProfileSafe } = require('../services/customerService');
const { syncBillStockSafe } = require('../services/inventoryService');
const { broadcastQueueRefresh } = require('../socket/queueHandler');
const {
  billingError, createBill, recordBillPayment, recordRefund,
  recomputeBill, paymentsForBill, dayEndSummary, billView, resolveItems, computeTotals,
} = require('../services/billingService');

/**
 * Phase 4 billing endpoints. Owner: everything in own business.
 * Barber (staff): create bill + record payment for own customers only,
 * list/view own bills; no refunds, void, advances queue, or day-end.
 * requireBusinessAccess attaches req.business (+ req.staffMember).
 */

function fail(res, err) {
  if (err && err.status) return res.status(err.status).json({ message: err.message });
  throw err;
}

const isStaff = (req) => req.user.role === 'staff';

async function loadBill(req, res) {
  const bill = await Bill.findById(req.params.id);
  if (!bill) {
    res.status(404).json({ message: 'Bill not found' });
    return null;
  }
  if (String(bill.business) !== String(req.business._id)) {
    res.status(403).json({ message: 'Not authorized for this bill' });
    return null;
  }
  if (isStaff(req) && String(bill.barberId || '') !== String(req.user.staffId || '')) {
    res.status(403).json({ message: 'You can only access your own bills' });
    return null;
  }
  return bill;
}

/** Mirror a fully-paid bill onto queue/appointment payment caches. */
async function syncPaymentCaches(bill) {
  try {
    const paid = bill.status === 'paid';
    if (bill.queue) {
      const queue = await Queue.findById(bill.queue);
      if (queue && String(queue.bill || '') === String(bill._id)) {
        queue.paymentStatus = paid ? 'paid' : (bill.balanceDuePaise > 0 && bill.amountPaidPaise + bill.advanceAdjustedPaise > 0 ? 'pending' : queue.paymentStatus);
        if (paid) queue.paidAt = queue.paidAt || new Date();
        await queue.save();
      }
    }
    if (bill.appointment && paid) {
      const appointment = await Appointment.findById(bill.appointment);
      if (appointment && appointment.paymentStatus !== 'paid') {
        appointment.paymentStatus = 'paid';
        appointment.paidAt = appointment.paidAt || new Date();
        await appointment.save();
      }
    }
  } catch { /* caches must never block billing */ }
}

function defaultQueueItems(queue) {
  return [{
    kind: 'service',
    refId: queue.serviceId || null,
    name: queue.serviceName || 'Service',
    qty: 1,
    unitPricePaise: queue.priceSnapshotPaise != null ? queue.priceSnapshotPaise : 0,
    barberId: queue.staffId || null,
    barberName: queue.staffName || '',
  }];
}

/**
 * POST /business/queue/:id/bill — complete (if needed) + bill a queue entry.
 * One bill per queue entry: a second call returns 409 with the existing bill.
 */
exports.createBillFromQueue = async (req, res, next) => {
  try {
    const business = req.business;
    const queue = req.queueEntry;
    const existing = queue.bill
      ? await Bill.findById(queue.bill)
      : await Bill.findOne({ business: business._id, queue: queue._id });
    if (existing) {
      return res.status(409).json({
        message: 'A bill already exists for this customer',
        bill: billView(existing, business, await paymentsForBill(existing._id)),
      });
    }
    if (!['waiting', 'called', 'in_service', 'completed'].includes(queue.status)) {
      return res.status(400).json({ message: `Cannot bill a ${queue.status} queue entry` });
    }

    const body = req.body || {};
    const items = Array.isArray(body.items) && body.items.length ? body.items : defaultQueueItems(queue);
    const appointment = queue.appointment ? await Appointment.findById(queue.appointment) : null;
    const customerName = queue.walkInName || queue.user?.name || appointment?.customerName || '';
    const customerPhone = queue.phone || queue.user?.phone || appointment?.customerPhone || '';
    let profile = queue.customerProfile || appointment?.customerProfile || null;
    if (!profile && normalizePhone(customerPhone)) {
      const found = await findOrCreateCustomerProfile({
        businessId: business._id, name: customerName, phone: customerPhone, userId: queue.user?._id || queue.user,
      }).catch(() => null);
      profile = found?._id || null;
    }

    const { bill, payments } = await createBill({
      business,
      user: req.user,
      items,
      discountPaise: body.discountPaise,
      discountPercent: body.discountPercent,
      taxPercent: body.taxPercent,
      customer: {
        user: queue.user?._id || queue.user || null,
        profile,
        name: customerName,
        phone: customerPhone,
      },
      queue: queue._id,
      appointment: queue.appointment || null,
      barberId: queue.staffId || null,
      barberName: queue.staffName || '',
      notes: body.notes,
      initialPayments: body.payments || [],
    });

    // Complete the visit as part of billing (idempotent if already done).
    if (queue.status !== 'completed') {
      queue.status = 'completed';
      queue.completedAt = new Date();
      const serviceStart = queue.startedAt || queue.calledAt;
      queue.actualDurationMin = serviceStart
        ? Math.max(0, Math.round(((queue.completedAt - new Date(serviceStart)) / 60000) * 10) / 10)
        : null;
      if (appointment) {
        appointment.status = 'completed';
        await appointment.save();
      }
      await notifyUser({
        user: queue.user, business, queue, appointment: queue.appointment,
        type: 'completed', templateData: { businessName: business.name || 'the business' },
      }).catch(() => {});
    }
    queue.bill = bill._id;
    if (profile && !queue.customerProfile) queue.customerProfile = profile;
    queue.paymentStatus = bill.status === 'paid' ? 'paid' : 'unpaid';
    if (bill.status === 'paid') queue.paidAt = queue.paidAt || new Date();
    await queue.save();
    await recomputeProfileSafe(profile);
    await syncPaymentCaches(bill);
    await broadcastQueueRefresh(business._id).catch(() => {});

    return res.status(201).json({
      bill: billView(bill, business, payments),
      queue: decorateEntry(queue, business),
    });
  } catch (err) {
    if (err && err.status) return fail(res, err);
    return next(err);
  }
};

/** POST /business/bills — standalone bill (retail / service without queue). */
exports.createStandaloneBill = async (req, res, next) => {
  try {
    const business = req.business;
    const body = req.body || {};
    const customer = body.customer || {};
    let profile = customer.profile || null;
    if (!profile && normalizePhone(customer.phone)) {
      const found = await findOrCreateCustomerProfile({
        businessId: business._id, name: customer.name || '', phone: customer.phone,
      }).catch(() => null);
      profile = found?._id || null;
    }
    // Barbers bill only under their own name; owner may pick any barber.
    let barberId = body.barberId || null;
    let barberName = body.barberName || '';
    if (isStaff(req)) {
      barberId = req.user.staffId;
      barberName = req.staffMember?.name || barberName;
    } else if (barberId && !barberName) {
      barberName = (business.staff || []).find((s) => String(s._id) === String(barberId))?.name || '';
    }
    const { bill, payments } = await createBill({
      business,
      user: req.user,
      items: body.items,
      discountPaise: body.discountPaise,
      discountPercent: body.discountPercent,
      taxPercent: body.taxPercent,
      customer: { profile, name: customer.name || '', phone: customer.phone || '' },
      barberId,
      barberName,
      notes: body.notes,
      initialPayments: body.payments || [],
    });
    await recomputeProfileSafe(profile);
    return res.status(201).json({ bill: billView(bill, business, payments) });
  } catch (err) {
    if (err && err.status) return fail(res, err);
    return next(err);
  }
};

/** GET /business/bills?status=&scope=today|all&dues=1 */
exports.listBills = async (req, res, next) => {
  try {
    const business = req.business;
    const filter = { business: business._id };
    if (isStaff(req)) filter.barberId = req.user.staffId;
    if (req.query.status) filter.status = req.query.status;
    if (req.query.dues === '1') {
      filter.balanceDuePaise = { $gt: 0 };
      filter.status = { $in: ['draft', 'partial'] };
    }
    if (req.query.scope === 'today') {
      const { start, end } = getTodayRange();
      filter.createdAt = { $gte: start, $lte: end };
    }
    let query = Bill.find(filter);
    if (typeof query?.sort === 'function') query = query.sort({ createdAt: -1 });
    if (typeof query?.limit === 'function') query = query.limit(200);
    const bills = (await query) || [];
    return res.json({ bills: bills.map((b) => billView(b, business)) });
  } catch (err) {
    return next(err);
  }
};

/** GET /business/bills/:id — invoice detail with payment ledger. */
exports.getBill = async (req, res, next) => {
  try {
    const bill = await loadBill(req, res);
    if (!bill) return undefined;
    const payments = await paymentsForBill(bill._id);
    recomputeBill(bill, payments);
    return res.json({
      bill: billView(bill, req.business, payments),
      business: {
        name: req.business.name,
        address: req.business.address || '',
        phone: req.business.phone || '',
        settings: req.business.settings || {},
      },
    });
  } catch (err) {
    return next(err);
  }
};

/** PUT /business/bills/:id — edit items/discount/tax before money is taken. */
exports.updateBill = async (req, res, next) => {
  try {
    const bill = await loadBill(req, res);
    if (!bill) return undefined;
    if (bill.status === 'void') return res.status(400).json({ message: 'Cannot edit a void bill' });
    const payments = await paymentsForBill(bill._id);
    const collected = payments.some((p) => (p.kind === 'bill' && p.status === 'verified') || p.kind === 'refund');
    if (collected) {
      return res.status(400).json({ message: 'Bill already has payments — refund or create a new bill instead of editing' });
    }
    const body = req.body || {};
    if (Array.isArray(body.items) && body.items.length) {
      bill.items = await resolveItems(body.items, req.business);
    }
    if (body.discountPaise != null || body.discountPercent != null) {
      const totals = computeTotals(bill.items, {
        discountPaise: body.discountPaise,
        discountPercent: body.discountPercent,
        taxPercent: body.taxPercent != null ? body.taxPercent : bill.taxPercent,
      });
      bill.discountPaise = totals.discountPaise;
    }
    if (body.taxPercent != null) bill.taxPercent = Number(body.taxPercent);
    if (body.notes != null) bill.notes = String(body.notes).slice(0, 500);
    recomputeBill(bill, payments);
    if (bill.advanceAdjustedPaise > bill.totalPaise) {
      return res.status(400).json({ message: 'Bill total cannot go below the adjusted advance' });
    }
    await bill.save();
    // Phase 6: edit before payment adjusts product stock to the new items.
    await syncBillStockSafe({ bill, business: req.business, user: req.user, payments });
    await recomputeProfileSafe(bill.customer?.profile);
    await syncPaymentCaches(bill);
    return res.json({ bill: billView(bill, req.business, payments) });
  } catch (err) {
    if (err && err.status) return fail(res, err);
    return next(err);
  }
};

/** POST /business/bills/:id/payments — split/partial payment recording. */
exports.recordPayment = async (req, res, next) => {
  try {
    const bill = await loadBill(req, res);
    if (!bill) return undefined;
    const { amountPaise, amount, method, reference } = req.body || {};
    const result = await recordBillPayment({
      bill, business: req.business, user: req.user, amountPaise, amount, method, reference,
    });
    await recomputeProfileSafe(result.bill.customer?.profile);
    await syncPaymentCaches(result.bill);
    return res.status(201).json({ bill: billView(result.bill, req.business, result.payments) });
  } catch (err) {
    if (err && err.status) return fail(res, err);
    return next(err);
  }
};

/** POST /business/bills/:id/refunds — owner-only manual refund record. */
exports.recordBillRefund = async (req, res, next) => {
  try {
    const bill = await loadBill(req, res);
    if (!bill) return undefined;
    const { amountPaise, amount, method, reason } = req.body || {};
    const result = await recordRefund({
      bill, business: req.business, user: req.user, amountPaise, amount, method, reason,
    });
    // Phase 6: a full refund restores product stock exactly once.
    await syncBillStockSafe({
      bill: result.bill, business: req.business, user: req.user, payments: result.payments,
    });
    await recomputeProfileSafe(result.bill.customer?.profile);
    return res.status(201).json({ bill: billView(result.bill, req.business, result.payments) });
  } catch (err) {
    if (err && err.status) return fail(res, err);
    return next(err);
  }
};

/** PUT /business/bills/:id/void — owner-only, only when no money collected. */
exports.voidBill = async (req, res, next) => {
  try {
    const bill = await loadBill(req, res);
    if (!bill) return undefined;
    if (bill.status === 'void') return res.status(400).json({ message: 'Bill is already void' });
    const payments = await paymentsForBill(bill._id);
    recomputeBill(bill, payments);
    if (bill.amountPaidPaise > 0 || bill.advanceAdjustedPaise > 0) {
      return res.status(400).json({ message: 'Refund the collected amount before voiding this bill' });
    }
    bill.status = 'void';
    bill.balanceDuePaise = 0;
    await bill.save();
    // Phase 6: voiding restores product stock exactly once.
    await syncBillStockSafe({ bill, business: req.business, user: req.user, payments });
    await recomputeProfileSafe(bill.customer?.profile);
    return res.json({ bill: billView(bill, req.business, payments) });
  } catch (err) {
    return next(err);
  }
};

/** GET /business/dues — open balances, oldest first. */
exports.listDues = async (req, res, next) => {
  try {
    const filter = {
      business: req.business._id,
      balanceDuePaise: { $gt: 0 },
      status: { $in: ['draft', 'partial'] },
    };
    if (isStaff(req)) filter.barberId = req.user.staffId;
    let query = Bill.find(filter);
    if (typeof query?.sort === 'function') query = query.sort({ createdAt: 1 });
    if (typeof query?.limit === 'function') query = query.limit(200);
    const bills = (await query) || [];
    const now = Date.now();
    return res.json({
      dues: bills.map((b) => ({
        ...billView(b, req.business),
        ageDays: Math.max(0, Math.floor((now - new Date(b.createdAt).getTime()) / 86400000)),
      })),
      totalDuePaise: bills.reduce((s, b) => s + (b.balanceDuePaise || 0), 0),
    });
  } catch (err) {
    return next(err);
  }
};

/**
 * GET /business/advances/pending — owner verification queue.
 * Source: appointments awaiting advance verification (Phase 0 flow),
 * enriched with the Payment ledger record when one exists.
 */
exports.listPendingAdvances = async (req, res, next) => {
  try {
    const business = req.business;
    let query = Appointment.find({
      business: business._id,
      paymentStatus: 'pending',
      paymentTransactionId: { $nin: ['', null] },
      status: { $in: ['pending', 'confirmed', 'checked_in'] },
    });
    if (typeof query?.sort === 'function') query = query.sort({ paymentInitiatedAt: 1 });
    if (typeof query?.limit === 'function') query = query.limit(100);
    const appointments = (await query) || [];

    const advances = [];
    for (const appt of appointments) {
      const svc = (business.services || []).find(
        (s) => String(s.name).trim().toLowerCase() === String(appt.serviceName || appt.service || '').trim().toLowerCase()
      );
      let advanceRupees = Number(appt.advanceAmount) || 0;
      if (!advanceRupees) {
        advanceRupees = Number(business.payments?.advanceAmount) || 0;
        if (business.payments?.advanceType === 'percentage' && svc?.price > 0) {
          advanceRupees = Math.round((svc.price * advanceRupees) / 100);
        }
      }
      const ledger = await Payment.findOne({
        business: business._id, appointment: appt._id, kind: 'advance', status: 'pending',
      }).catch(() => null);
      advances.push({
        appointmentId: appt._id,
        customerName: appt.customerName || '',
        customerPhone: appt.customerPhone || '',
        serviceName: appt.serviceName || appt.service || '',
        staffName: appt.staffName || '',
        date: appt.date,
        timeSlot: appt.timeSlot,
        method: appt.paymentMethod || 'upi',
        reference: appt.paymentTransactionId || '',
        amountPaise: ledger?.amountPaise ?? rupeesToPaise(advanceRupees),
        submittedAt: appt.paymentInitiatedAt || appt.createdAt,
        paymentId: ledger?._id || null,
      });
    }
    return res.json({ advances });
  } catch (err) {
    return next(err);
  }
};

/** GET /business/day-end?date=YYYY-MM-DD — owner reconciliation view. */
exports.getDayEnd = async (req, res, next) => {
  try {
    const dateKey = /^\d{4}-\d{2}-\d{2}$/.test(req.query.date || '') ? req.query.date : istDateKey();
    const { start, end } = dayRangeForDateKey(dateKey);
    const range = { $gte: start, $lte: end };
    let payQuery = Payment.find({ business: req.business._id, createdAt: range });
    if (typeof payQuery?.sort === 'function') payQuery = payQuery.sort({ createdAt: 1 });
    const payments = (await payQuery) || [];
    let billQuery = Bill.find({ business: req.business._id, createdAt: range });
    if (typeof billQuery?.sort === 'function') billQuery = billQuery.sort({ createdAt: 1 });
    const bills = (await billQuery) || [];
    return res.json({
      date: dateKey,
      summary: dayEndSummary(payments, bills),
      bills: bills.map((b) => billView(b, req.business)),
    });
  } catch (err) {
    return next(err);
  }
};

exports.__test = { billingError };
