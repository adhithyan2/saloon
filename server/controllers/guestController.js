const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const CustomerProfile = require('../models/CustomerProfile');
const { dayRangeForDateKey, istDateKey, dateKeyOf } = require('../utils/helpers');
const { getSalon, sendSetupRequired } = require('../services/salonService');
const { checkBooking, staffOffersService } = require('../services/availabilityService');
const { snapshotFromService } = require('../services/snapshotService');
const { createQueueEntry } = require('../services/tokenService');
const {
  normalizePhone, phoneVariants, tokenLabel,
  checkQueueEntryAllowed, findOrCreateCustomerProfile,
} = require('../services/queueService');
const { estimateWaitMinutes } = require('../services/etaService');
const { loadGuestTracking, buildTracking } = require('../services/trackingService');
const { submitReview } = require('../services/customerService');
const { createInAppNotification } = require('../services/notificationService');
const {
  resolveStyleInput, styleSnapshot, styleView, matchServiceForStyle,
  resolveCustomerPhotoInput, customerPhotoView,
} = require('../config/haircutStyles');
const { emitToBusiness, broadcastQueueRefresh } = require('../socket/queueHandler');

/**
 * Guest booking (no customer account).
 *
 * Product flow: pick a haircut/service + time slot (or join as a
 * walk-in) with just name + phone -> the booking enters that date's
 * queue immediately and the guest gets a queue token + a tracking
 * link. Tracking (and the "1 person ahead" moment) is phone-verified;
 * there is no customer login anywhere.
 */

const SALON_SELECT = 'name owner avgServiceTime services staff openingHours timeSlots isActive businessStatus appointmentSettings queueSettings settings payments';

function validateGuest(body = {}) {
  const name = String(body.name || '').trim().slice(0, 80);
  if (!name) return { error: 'Your name is required' };
  const phone = normalizePhone(body.phone);
  if (!phone) return { error: 'Enter a valid 10-digit phone number' };
  return { name, phone };
}

function matchService(salon, body = {}) {
  const services = salon.services || [];
  const serviceId = body.serviceId || body.service_id;
  const serviceName = body.service || body.serviceName;
  const doc = services.find(
    (sv) => (serviceId && String(sv._id) === String(serviceId))
      || (serviceName && String(sv.name).trim().toLowerCase() === String(serviceName).trim().toLowerCase())
  ) || null;
  return { doc, serviceId, serviceName };
}

function matchStaff(salon, body = {}) {
  const requested = body.staffId || body.staff || body.barberId;
  if (!requested || requested === 'any') return { doc: null, any: true };
  const doc = (salon.staff || []).find((m) => String(m._id) === String(requested)) || null;
  return { doc, any: false, requested };
}

// Regular-customer recognition by phone, captured BEFORE find-or-create
// so a first-time guest is not reported as returning.
async function recogniseCustomer(salon, name, phone) {
  let existing = null;
  try {
    existing = await CustomerProfile.findOne({
      business: salon._id, phone: { $in: phoneVariants(phone) },
    });
  } catch { existing = null; }
  const profile = await findOrCreateCustomerProfile({
    businessId: salon._id, name, phone,
  });
  const visitCount = Number(existing?.visitCount) || 0;
  return {
    profile,
    customer: {
      profileId: profile?._id || null,
      name: existing?.name || name,
      phone,
      isReturning: Boolean(existing),
      isRegular: visitCount > 0,
      visitCount,
      totalSpendPaise: Number(existing?.totalSpendPaise) || 0,
      lastVisitAt: existing?.lastVisitAt || null,
    },
  };
}

async function notifyOwnerOfBooking(salon, message, appointmentId) {
  if (salon.owner) {
    await createInAppNotification({
      user: { _id: salon.owner },
      title: 'New booking received',
      message,
      type: 'appointment',
      data: { business: salon._id, appointment: appointmentId || null, type: 'booking_confirmed' },
    }).catch(() => null);
    emitToBusiness(salon._id, 'booking-notification', { message, timestamp: new Date() });
  }
  await broadcastQueueRefresh(salon._id);
}

function bookingResponse({ salon, appointment, queue, tokenNumber, customer, tracking, dateKey, timeSlot }) {
  const label = tokenLabel(salon, tokenNumber);
  const style = styleView(queue, appointment);
  const customerPhotoUrl = customerPhotoView(queue, appointment);
  return {
    style,
    customerPhotoUrl,
    appointment: appointment ? {
      id: appointment._id,
      _id: appointment._id,
      service: appointment.serviceName || appointment.service,
      serviceId: appointment.serviceId || null,
      serviceName: appointment.serviceName || appointment.service,
      style,
      styleId: appointment.styleId || null,
      styleName: appointment.styleName || '',
      styleImage: appointment.styleImage || '',
      customerPhotoUrl: appointment.customerPhotoUrl || '',
      date: dateKey,
      timeSlot: timeSlot || appointment.timeSlot,
      staffId: appointment.staffId || null,
      staffName: appointment.staffName || '',
      barberName: appointment.staffName || '',
      status: appointment.status,
      tokenNumber,
      tokenLabel: label,
      priceSnapshotPaise: appointment.priceSnapshotPaise ?? null,
      price: appointment.priceSnapshot ?? null,
      durationSnapshot: appointment.durationSnapshot ?? null,
      customerName: appointment.customerName || customer.name,
    } : null,
    queue: {
      id: queue._id,
      _id: queue._id,
      tokenNumber,
      tokenLabel: label,
      status: queue.status,
      queueDate: dateKey,
      date: dateKey,
      timeSlot: timeSlot || null,
      serviceId: queue.serviceId || null,
      serviceName: queue.serviceName || '',
      style,
      styleId: queue.styleId || null,
      styleName: queue.styleName || '',
      styleImage: queue.styleImage || '',
      customerPhotoUrl: queue.customerPhotoUrl || '',
      staffId: queue.staffId || null,
      staffName: queue.staffName || '',
    },
    tracking,
    customer,
    salon: { name: salon.name },
    trackingUrl: `/track/${queue._id}?phone=${customer.phone}`,
  };
}

/**
 * POST /api/guest/book — book a service + slot, get a queue token.
 * Body: { name, phone, serviceId|service, staffId? ('any' allowed),
 *         date: 'YYYY-MM-DD', timeSlot: 'HH:MM', notes?, styleId? }
 * styleId is an optional haircut-style catalogue id (GET
 * /api/salon/styles); it is snapshotted onto the appointment + queue
 * entry, and when no service is sent the style's matched salon
 * service is used.
 * The booking enters that date's queue immediately (status waiting),
 * whether the date is today or in the future.
 */
exports.bookGuest = async (req, res, next) => {
  try {
    const guest = validateGuest(req.body);
    if (guest.error) return res.status(400).json({ message: guest.error });
    const { date, timeSlot, notes } = req.body || {};
    const dateKey = dateKeyOf(date);
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(dateKey)) {
      return res.status(400).json({ message: 'A valid booking date (YYYY-MM-DD) is required' });
    }
    if (!timeSlot) return res.status(400).json({ message: 'A time slot is required' });
    const styleCheck = resolveStyleInput(req.body);
    if (styleCheck.error) return res.status(400).json({ message: styleCheck.error });
    const style = styleCheck.style;
    const photoCheck = resolveCustomerPhotoInput(req.body);
    if (photoCheck.error) return res.status(400).json({ message: photoCheck.error });

    const salon = await getSalon(SALON_SELECT);
    if (!salon) return sendSetupRequired(res);

    const matched = matchService(salon, req.body);
    const { serviceName } = matched;
    let serviceDoc = matched.doc;
    // Style-only booking: infer the style's salon service. An explicit
    // but unknown service still 400s below (never silently replaced).
    if (!serviceDoc && style && !matched.serviceId && !matched.serviceName) {
      serviceDoc = matchServiceForStyle(style, salon.services || []);
    }
    if ((salon.services || []).length > 0 && !serviceDoc) {
      return res.status(400).json({ message: 'Please choose a service from the list' });
    }
    const staff = matchStaff(salon, req.body);
    if (!staff.any && !staff.doc) {
      return res.status(400).json({ message: 'Selected barber not found' });
    }

    // Slot conflict + barber schedule/break/holiday/qualification +
    // any-barber auto-assign (existing availability engine).
    const check = await checkBooking({
      business: salon,
      serviceDoc: serviceDoc || null,
      staffDoc: staff.doc,
      date: dateKey,
      timeSlot,
    });
    if (!check.ok) return res.status(check.status || 400).json({ message: check.message });
    const barber = check.staffDoc;

    const { profile, customer } = await recogniseCustomer(salon, guest.name, guest.phone);

    // Queue caps for the booking date (paused only blocks today).
    const gate = await checkQueueEntryAllowed({
      business: salon,
      identity: { phone: guest.phone, customerProfile: profile?._id },
      dateKey,
    });
    if (!gate.ok) return res.status(gate.status).json({ message: gate.message });

    const isToday = dateKey === istDateKey();
    const appointment = await Appointment.create({
      user: null,
      business: salon._id,
      service: serviceDoc?.name || String(serviceName).trim(),
      ...snapshotFromService(serviceDoc),
      serviceName: serviceDoc?.name || String(serviceName).trim(),
      ...styleSnapshot(style),
      customerPhotoUrl: photoCheck.customerPhotoUrl,
      source: 'online',
      customerProfile: profile?._id || null,
      customerName: guest.name,
      customerPhone: guest.phone,
      staffId: barber?._id || null,
      staffName: barber?.name || '',
      date: new Date(`${dateKey}T00:00:00.000Z`),
      timeSlot,
      notes: String(notes || '').slice(0, 500),
      status: isToday ? 'checked_in' : 'confirmed',
      checkedInAt: isToday ? new Date() : undefined,
      tokenNumber: null, // set from the queue entry below
      bookingType: isToday ? 'today' : 'advance',
      paymentStatus: 'none', // pay at the salon; billing is owner-side
      advanceAmount: 0,
      amount: 0,
    });

    let queue;
    let tokenNumber;
    try {
      const { start, end } = dayRangeForDateKey(dateKey);
      const activeCount = await Queue.countDocuments({
        business: salon._id,
        queueDate: { $gte: start, $lte: end },
        status: { $in: ['waiting', 'called', 'in_service'] },
      });
      ({ queue, tokenNumber } = await createQueueEntry({
        business: salon._id,
        user: null,
        appointment: appointment._id,
        walkInName: guest.name,
        customerProfile: profile?._id || null,
        phone: guest.phone,
        source: 'online',
        ...(serviceDoc ? (({ priceSnapshot, ...rest }) => rest)(snapshotFromService(serviceDoc)) : {}),
        ...styleSnapshot(style),
        customerPhotoUrl: photoCheck.customerPhotoUrl,
        staffId: barber?._id || null,
        staffName: barber?.name || '',
        appointmentDate: appointment.date,
        appointmentTimeSlot: timeSlot,
        queueDate: start,
        status: 'waiting',
        position: activeCount + 1,
        estimatedWaitTime: estimateWaitMinutes(activeCount, salon),
      }));
    } catch (err) {
      // Never leave a slot booked without its token.
      try {
        if (typeof Appointment.findByIdAndDelete === 'function') {
          await Appointment.findByIdAndDelete(appointment._id);
        } else if (typeof appointment.save === 'function') {
          appointment.status = 'cancelled';
          await appointment.save();
        }
      } catch { /* best-effort rollback */ }
      throw err;
    }

    appointment.tokenNumber = tokenNumber;
    if (typeof appointment.save === 'function') {
      try { await appointment.save(); } catch { /* token already on queue entry */ }
    }

    const tracking = await loadGuestTracking(queue._id, guest.phone)
      || buildTracking({ queue, business: salon, entries: [queue], appointment });

    await notifyOwnerOfBooking(
      salon,
      `${guest.name} booked ${appointment.serviceName}${style ? ` (${style.name})` : ''} on ${dateKey} at ${timeSlot} (token ${tokenLabel(salon, tokenNumber)})`,
      appointment._id
    );

    return res.status(201).json(bookingResponse({
      salon, appointment, queue, tokenNumber, customer, tracking, dateKey, timeSlot,
    }));
  } catch (error) {
    return next(error);
  }
};

/**
 * POST /api/guest/queue/join — walk-in: join today's queue, get a token.
 * Body: { name, phone, serviceId|service, staffId? ('any' allowed),
 *         styleId? } — styleId as in bookGuest above.
 */
exports.joinGuestQueue = async (req, res, next) => {
  try {
    const guest = validateGuest(req.body);
    if (guest.error) return res.status(400).json({ message: guest.error });
    const styleCheck = resolveStyleInput(req.body);
    if (styleCheck.error) return res.status(400).json({ message: styleCheck.error });
    const style = styleCheck.style;
    const photoCheck = resolveCustomerPhotoInput(req.body);
    if (photoCheck.error) return res.status(400).json({ message: photoCheck.error });

    const salon = await getSalon(SALON_SELECT);
    if (!salon) return sendSetupRequired(res);
    if (salon.isActive === false || (salon.businessStatus && salon.businessStatus !== 'active')) {
      return res.status(400).json({ message: 'The salon is not accepting walk-ins right now' });
    }

    const matched = matchService(salon, req.body);
    const { serviceName } = matched;
    let serviceDoc = matched.doc;
    if (!serviceDoc && style && !matched.serviceId && !matched.serviceName) {
      serviceDoc = matchServiceForStyle(style, salon.services || []);
    }
    if ((salon.services || []).length > 0 && !serviceDoc) {
      return res.status(400).json({ message: 'Please choose a service from the list' });
    }
    if (serviceDoc && serviceDoc.isAvailable === false) {
      return res.status(400).json({ message: 'This service is not available' });
    }

    const staff = matchStaff(salon, req.body);
    if (!staff.any && !staff.doc) {
      return res.status(400).json({ message: 'Selected barber not found' });
    }
    let barber = staff.doc;
    const dateKey = istDateKey();
    const { start, end } = dayRangeForDateKey(dateKey);
    if (barber) {
      if (barber.isActive === false) {
        return res.status(400).json({ message: 'This barber is not available' });
      }
      if (serviceDoc && !staffOffersService(barber, serviceDoc._id)) {
        return res.status(400).json({ message: `${barber.name} does not offer this service` });
      }
    } else {
      // Any barber: least-loaded qualified barber in today's queue.
      const qualified = (salon.staff || []).filter(
        (m) => m.isActive !== false && (!serviceDoc || staffOffersService(m, serviceDoc._id))
      );
      if (qualified.length === 0 && (salon.staff || []).length > 0) {
        return res.status(400).json({ message: 'No barber offers this service' });
      }
      if (qualified.length > 0) {
        let rowsQuery = Queue.find({
          business: salon._id,
          queueDate: { $gte: start, $lte: end },
          status: { $in: ['waiting', 'called', 'in_service'] },
        });
        if (rowsQuery && typeof rowsQuery.select === 'function') rowsQuery = rowsQuery.select('staffId');
        const activeRows = (await rowsQuery) || [];
        const load = new Map(qualified.map((m) => [String(m._id), 0]));
        for (const row of activeRows) {
          if (row.staffId && load.has(String(row.staffId))) {
            load.set(String(row.staffId), load.get(String(row.staffId)) + 1);
          }
        }
        barber = [...qualified].sort(
          (a, b) => load.get(String(a._id)) - load.get(String(b._id))
            || String(a.name).localeCompare(String(b.name))
        )[0];
      }
    }

    const { profile, customer } = await recogniseCustomer(salon, guest.name, guest.phone);
    const gate = await checkQueueEntryAllowed({
      business: salon,
      identity: { phone: guest.phone, customerProfile: profile?._id },
      dateKey,
    });
    if (!gate.ok) return res.status(gate.status).json({ message: gate.message });

    const activeCount = await Queue.countDocuments({
      business: salon._id,
      queueDate: { $gte: start, $lte: end },
      status: { $in: ['waiting', 'called', 'in_service'] },
    });
    const snapshot = serviceDoc
      ? (({ priceSnapshot, ...rest }) => rest)(snapshotFromService(serviceDoc))
      : { serviceName: String(serviceName || '').trim() };
    const { queue, tokenNumber } = await createQueueEntry({
      business: salon._id,
      user: null,
      walkInName: guest.name,
      customerProfile: profile?._id || null,
      phone: guest.phone,
      source: 'walkin',
      ...snapshot,
      ...styleSnapshot(style),
      customerPhotoUrl: photoCheck.customerPhotoUrl,
      staffId: barber?._id || null,
      staffName: barber?.name || '',
      queueDate: start,
      status: 'waiting',
      position: activeCount + 1,
      estimatedWaitTime: estimateWaitMinutes(activeCount, salon),
    });

    const tracking = await loadGuestTracking(queue._id, guest.phone)
      || buildTracking({ queue, business: salon, entries: [queue] });

    await notifyOwnerOfBooking(
      salon,
      `${guest.name} joined the queue as a walk-in${style ? ` (${style.name})` : ''} (token ${tokenLabel(salon, tokenNumber)})`,
      null
    );

    return res.status(201).json(bookingResponse({
      salon, appointment: null, queue, tokenNumber, customer, tracking, dateKey, timeSlot: null,
    }));
  } catch (error) {
    return next(error);
  }
};

/**
 * GET /api/guest/track/:queueId?phone=XXXXXXXXXX
 * Phone-verified; wrong phone and unknown token both answer 404.
 */
exports.trackGuest = async (req, res, next) => {
  try {
    const tracking = await loadGuestTracking(req.params.queueId, req.query.phone);
    if (!tracking) {
      return res.status(404).json({ message: 'Token not found. Check the link and phone number.' });
    }
    return res.json({ tracking });
  } catch (error) {
    return next(error);
  }
};

/**
 * POST /api/guest/reviews — review a completed visit, verified by the
 * booking phone (no account). Body: { queueId, phone, name?, rating, comment? }
 */
exports.createGuestReview = async (req, res, next) => {
  try {
    const { queueId, appointmentId, phone, name, rating, comment } = req.body || {};
    if (!normalizePhone(phone)) {
      return res.status(400).json({ message: 'Enter a valid 10-digit phone number' });
    }
    const review = await submitReview({
      phone, name, queueId, appointmentId, rating, comment,
    });
    const plain = typeof review.toObject === 'function' ? review.toObject() : { ...review };
    return res.status(201).json({
      review: { ...plain, displayName: plain.customerName || 'Customer' },
    });
  } catch (error) {
    if (error && error.status) return res.status(error.status).json({ message: error.message });
    return next(error);
  }
};
