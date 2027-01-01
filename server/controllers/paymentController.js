const Appointment = require('../models/Appointment');
const Business = require('../models/Business');
const Queue = require('../models/Queue');
const { getTodayRange, isTodayIST } = require('../utils/helpers');
const { createQueueEntry } = require('../services/tokenService');
const { queueSnapshotFromAppointment } = require('../services/snapshotService');
const { notifyUser } = require('../services/notificationService');
const { estimateWaitMinutes } = require('../services/etaService');
const { emitToBusiness, broadcastQueueRefresh } = require('../socket/queueHandler');
const { checkQueueEntryAllowed, findOrCreateCustomerProfile, tokenLabel, normalizePhone } = require('../services/queueService');
const Payment = require('../models/Payment');
const { rupeesToPaise } = require('../utils/money');

/**
 * Owner-side advance verification + queue payment collection.
 * Guests book without an account and pay at the salon (billing);
 * there is no customer payment endpoint.
 */
// Phase 4: every advance movement also lands in the Payment ledger so a
// verified advance can adjust into the bill and day-end totals reconcile.
// Appointment payment fields remain the denormalised cache (Phase 0).
// Guests pay at the salon and have no account: notifications go to the
// booking phone. Legacy appointments keep their user recipient.
function guestRecipient(appointment, queue) {
  const phone = normalizePhone(appointment?.customerPhone || queue?.phone);
  if (phone) return { _id: appointment?.user || queue?.user?._id || undefined, phone: `+91${phone}` };
  return appointment?.user || queue?.user || null;
}

const ledgerMethod = (method) => {
  const m = String(method || '').trim().toLowerCase();
  if (m === 'cash' || m === 'pay_at_salon') return 'cash';
  if (m === 'card') return 'card';
  return 'upi';
};

async function upsertAdvancePayment(appointment, business, { status, method, reference, amountRupees, verifiedBy } = {}) {
  try {
    const amountPaise = rupeesToPaise(amountRupees ?? appointment.advanceAmount ?? appointment.amount ?? 0);
    let payment = await Payment.findOne({
      business: business._id, appointment: appointment._id, kind: 'advance',
      status: { $in: ['pending', 'verified'] },
    });
    if (!payment) {
      if (!amountPaise && status === 'pending') return null;
      payment = new Payment({
        business: business._id,
        appointment: appointment._id,
        customerProfile: appointment.customerProfile || null,
        kind: 'advance',
        method: ledgerMethod(method || appointment.paymentMethod),
        amountPaise,
        reference: String(reference || appointment.paymentTransactionId || '').slice(0, 120),
        status: status || 'pending',
      });
    } else {
      if (amountPaise) payment.amountPaise = amountPaise;
      if (method) payment.method = ledgerMethod(method);
      if (reference) payment.reference = String(reference).slice(0, 120);
      if (status) payment.status = status;
      if (!payment.customerProfile && appointment.customerProfile) payment.customerProfile = appointment.customerProfile;
    }
    if (status === 'verified') {
      payment.verifiedBy = verifiedBy || payment.verifiedBy || null;
      payment.verifiedAt = payment.verifiedAt || new Date();
      payment.receivedBy = payment.receivedBy || verifiedBy || null;
    }
    await payment.save();
    return payment;
  } catch {
    return null; // ledger must never break the booking/payment flow
  }
}

async function createQueueForAppointment(appointment, business) {
  // Queue entry (and token issuance) only happens on the appointment day;
  // future bookings get their token at check-in.
  if (!isTodayIST(appointment.date)) return null;
  const existingQueue = await Queue.findOne({
    appointment: appointment._id,
    status: { $in: ['waiting', 'called', 'in_service'] },
  });
  if (existingQueue) return existingQueue;
  // Phase 3: paused queue / caps defer token issuance; the appointment
  // stays confirmed and gets its token at check-in when the queue opens.
  const profile = await findOrCreateCustomerProfile({
    businessId: appointment.business,
    name: appointment.customerName || '',
    phone: appointment.customerPhone || '',
    userId: appointment.user,
  }).catch(() => null);
  const gate = await checkQueueEntryAllowed({
    business,
    identity: { user: appointment.user, phone: appointment.customerPhone || '', customerProfile: profile?._id },
  });
  if (!gate.ok) return null;

  const { start, end } = getTodayRange();
  const waitingCount = await Queue.countDocuments({
    business: appointment.business,
    queueDate: { $gte: start, $lte: end },
    status: { $in: ['waiting', 'called', 'in_service'] },
  });
  const { queue, tokenNumber } = await createQueueEntry({
    business: appointment.business,
    user: appointment.user,
    appointment: appointment._id,
    ...queueSnapshotFromAppointment(appointment),
    customerProfile: profile?._id || appointment.customerProfile || null,
    queueDate: start,
    status: 'waiting',
    position: waitingCount + 1,
    estimatedWaitTime: estimateWaitMinutes(waitingCount, business),
  });
  appointment.tokenNumber = tokenNumber;
  appointment.checkedInAt = new Date();
  if (profile && !appointment.customerProfile) appointment.customerProfile = profile._id;
  await appointment.save();
  await broadcastQueueRefresh(appointment.business);
  return queue;
}

async function notifyBookingConfirmed(appointment, business, queue, recipient) {
  const waitingCount = await Queue.countDocuments({
    business: appointment.business,
    queueDate: { $gte: getTodayRange().start, $lte: getTodayRange().end },
    status: { $in: ['waiting', 'called', 'in_service'] },
    tokenNumber: { $lt: queue.tokenNumber },
  });
  await notifyUser({
    user: recipient,
    business,
    queue,
    appointment: appointment._id,
    type: 'booking_confirmed',
    templateData: {
      businessName: business.name || 'the business',
      tokenNumber: queue.tokenNumber,
      peopleAhead: waitingCount,
      waitTime: estimateWaitMinutes(waitingCount, business),
    },
  });
}

async function notifyAppointmentScheduled(appointment, business, recipient) {
  await notifyUser({
    user: recipient,
    business,
    queue: null,
    appointment: appointment._id,
    type: 'appointment_scheduled',
    templateData: {
      businessName: business.name || 'the business',
      date: appointment.date ? new Date(appointment.date).toISOString().split('T')[0] : '',
      timeSlot: appointment.timeSlot,
      startTime: appointment.expectedStartTime || appointment.timeSlot,
      endTime: appointment.expectedEndTime || '',
      arriveBy: appointment.arrivalWindowStart
        ? `${String(appointment.arrivalWindowStart.getHours()).padStart(2, '0')}:${String(appointment.arrivalWindowStart.getMinutes()).padStart(2, '0')}`
        : '',
      staffName: appointment.staffName || '',
    },
  });
}

exports.verifyAppointmentPayment = async (req, res, next) => {
  try {
    const { status } = req.body;

    const business = await Business.findOne({ owner: req.user._id });
    if (!business) {
      return res.status(404).json({ message: 'Business not found' });
    }

    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) {
      return res.status(404).json({ message: 'Appointment not found' });
    }
    if (String(appointment.business) !== String(business._id)) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    if (appointment.paymentStatus === 'paid') {
      return res.status(400).json({ message: 'Payment for this appointment is already confirmed' });
    }

    const desired = String(status || 'paid').toLowerCase();

    if (desired === 'failed') {
      appointment.paymentStatus = 'failed';
      await appointment.save();
      await upsertAdvancePayment(appointment, business, { status: 'failed', verifiedBy: req.user._id });
      return res.json({
        appointment,
        message: 'Payment marked as failed. The customer can retry or pay at the business.',
      });
    }

    if (desired !== 'paid') {
      return res.status(400).json({ message: 'Invalid payment status' });
    }

    const matchedService = (business.services || []).find(
      (s) => s && String(s.name).trim().toLowerCase() === String(appointment.service).trim().toLowerCase()
    );
    const servicePrice = matchedService && Number(matchedService.price) > 0 ? Number(matchedService.price) : 0;
    let advance = Number(business.payments?.advanceAmount) || 0;
    if (business.payments?.advanceType === 'percentage' && servicePrice > 0) {
      advance = Math.round((servicePrice * advance) / 100);
    }
    appointment.paymentStatus = 'paid';
    appointment.amount = Number(appointment.amount) || advance;
    appointment.paidAt = new Date();
    if (appointment.status === 'pending') {
      appointment.status = 'confirmed'; // advance bookings stay 'confirmed' (Phase 0)
    }
    await appointment.save();
    await upsertAdvancePayment(appointment, business, {
      status: 'verified', amountRupees: appointment.amount || advance, verifiedBy: req.user._id,
    });

    const queue = await createQueueForAppointment(appointment, business);
    if (queue) {
      await notifyBookingConfirmed(appointment, business, queue, guestRecipient(appointment, queue));
    } else if (!isTodayIST(appointment.date)) {
      await notifyAppointmentScheduled(appointment, business, guestRecipient(appointment, null));
    }

    emitToBusiness(business._id, 'queue-refresh', { refresh: true, timestamp: new Date() });
    emitToBusiness(business._id, 'appointments-refresh', { refresh: true, timestamp: new Date() });

    res.json({
      appointment,
      message: queue
        ? 'Payment confirmed. Token assigned to the customer.'
        : 'Payment confirmed. Token will be assigned at check-in.',
    });
  } catch (error) {
    next(error);
  }
};

exports.collectQueuePayment = async (req, res, next) => {
  try {
    const business = await Business.findOne({ owner: req.user._id });
    if (!business) {
      return res.status(404).json({ message: 'Business not found' });
    }

    const queue = await Queue.findById(req.params.id).populate('user', 'name email phone phoneVerified');
    if (!queue) {
      return res.status(404).json({ message: 'Queue entry not found' });
    }
    if (String(queue.business) !== String(business._id)) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const { amount, method } = req.body;

    let appointment = null;
    if (queue.appointment) {
      appointment = await Appointment.findById(queue.appointment);
      if (appointment) {
        if (amount !== undefined && Number(amount) >= 0) {
          appointment.paymentStatus = 'paid';
          appointment.amount = Number(amount);
          appointment.paymentMethod = String(method || 'pay_at_salon').trim();
          appointment.paymentTransactionId = '';
          appointment.paymentInitiatedAt = appointment.paymentInitiatedAt || new Date();
          appointment.paidAt = new Date();
          await appointment.save();
          const ledger = await upsertAdvancePayment(appointment, business, {
            status: 'verified', method, amountRupees: Number(amount), verifiedBy: req.user._id,
          });
          if (ledger && !ledger.queue) { ledger.queue = queue._id; await ledger.save().catch(() => {}); }
        }
      }
    }

    if (appointment) {
      await notifyUser({
        user: guestRecipient(appointment, queue),
        business,
        queue,
        appointment: appointment._id,
        type: 'payment_received',
        templateData: {
          businessName: business.name || 'the business',
          amount: Number(appointment.amount) || 0,
          tokenNumber: tokenLabel(business, appointment.tokenNumber || queue.tokenNumber) || '',
        },
      });
    }

    res.json({ queue, appointment });
  } catch (error) {
    next(error);
  }
};
