const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const Business = require('../models/Business');
const User = require('../models/User');
const { getTodayRange, nowMinutesIST, isTodayIST, dateKeyOf, istDateKey } = require('../utils/helpers');
const { notifyUser, formatDate, createInAppNotification } = require('../services/notificationService');
const { emitToBusiness } = require('../socket/queueHandler');
const { snapshotFromService } = require('../services/snapshotService');
const { checkBooking } = require('../services/availabilityService');

const CHECKIN_WINDOW_MINUTES = 15;

exports.createAppointment = async (req, res, next) => {
  try {
    const { business, service, serviceId, date, timeSlot, notes, staff, staffId, bookingType } = req.body;
    if (!business || !service || !date || !timeSlot) {
      return res.status(400).json({ message: 'business, service, date and timeSlot are required' });
    }

    // Phase 0: no token at booking time. Tokens are issued atomically at
    // queue entry (check-in approval / join), so bookings can never collide
    // with walk-ins or each other.
    const businessDoc = await Business.findById(business)
      .select('name avgServiceTime owner payments services staff openingHours timeSlots isActive approvalStatus businessStatus appointmentSettings');
    if (!businessDoc) {
      return res.status(404).json({ message: 'Business not found' });
    }
    const matchedServiceDoc = (businessDoc.services || []).find(
      (sv) => (serviceId && String(sv._id) === String(serviceId))
        || String(sv.name).trim().toLowerCase() === String(service).trim().toLowerCase()
    );
    if ((businessDoc.services || []).length > 0 && !matchedServiceDoc) {
      return res.status(400).json({ message: 'Service not found for this business' });
    }
    const requestedStaff = staffId || staff;
    let staffDoc = null;
    if (requestedStaff && requestedStaff !== 'any') {
      staffDoc = (businessDoc.staff || []).find((m) => String(m._id) === String(requestedStaff)) || null;
      if (!staffDoc) {
        return res.status(400).json({ message: 'Selected barber not found' });
      }
    }

    // Phase 2: schedule/break/holiday + per-barber conflict enforcement.
    // No barber chosen = "any barber" auto-assign (least-booked free
    // qualified barber); rejected when every qualified barber is busy.
    const check = await checkBooking({
      business: businessDoc,
      serviceDoc: matchedServiceDoc || null,
      staffDoc,
      date,
      timeSlot,
    });
    if (!check.ok) {
      return res.status(check.status || 400).json({ message: check.message });
    }
    staffDoc = check.staffDoc;

    const requirePayment = Boolean(businessDoc?.payments?.requirePayment);
    let advanceAmount = Number(businessDoc?.payments?.advanceAmount) || 0;
    if (requirePayment && businessDoc.payments?.advanceType === 'percentage') {
      const servicePrice = Number(matchedServiceDoc?.price) || 0;
      advanceAmount = Math.round((servicePrice * advanceAmount) / 100);
    }

    const appointment = await Appointment.create({
      user: req.user._id,
      business,
      service,
      ...snapshotFromService(matchedServiceDoc),
      serviceName: matchedServiceDoc?.name || service,
      source: 'online',
      customerName: req.user?.name || '',
      customerPhone: req.user?.phone || '',
      staffId: staffDoc?._id,
      staffName: staffDoc?.name || '',
      date,
      timeSlot,
      notes,
      status: 'confirmed',
      tokenNumber: null,
      bookingType: ['today', 'advance'].includes(bookingType)
        ? bookingType
        : (isTodayIST(date) ? 'today' : 'advance'),
      paymentStatus: requirePayment ? 'pending' : 'none',
      advanceAmount,
      amount: advanceAmount,
    });

    await notifyUser({
      user: req.user,
      business: businessDoc,
      queue: null,
      appointment: appointment._id,
      type: 'booking_confirmed',
      templateData: {
        businessName: businessDoc?.name || 'the business',
        // Token is assigned at check-in; templates must not promise one yet.
        tokenNumber: 'assigned at check-in',
        peopleAhead: 0,
        waitTime: 0,
      },
    });

    if (businessDoc?.owner) {
      await createInAppNotification({
        user: { _id: businessDoc.owner },
        title: 'New booking received',
        message: `${req.user.name} booked ${service}${timeSlot ? ' at ' + timeSlot : ''}`,
        type: 'appointment',
        data: {
          business: businessDoc._id,
          appointment: appointment._id,
          type: 'booking_confirmed',
        },
      });
      emitToBusiness(businessDoc._id, 'booking-notification', {
        message: 'New booking received',
        timestamp: new Date(),
      });
    }

    res.status(201).json({
      appointment,
      payment: {
        required: requirePayment,
        advanceAmount,
        paymentMode: businessDoc?.payments?.paymentMode || 'both',
        upiId: businessDoc?.payments?.upiId || '',
        paymentQr: businessDoc?.payments?.paymentQr || '',
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.getAppointments = async (req, res, next) => {
  try {
    const appointments = await Appointment.find({ user: req.user._id })
      .populate('business', 'name category')
      .sort({ date: -1 });
    res.json({ appointments });
  } catch (error) {
    next(error);
  }
};

exports.getAppointment = async (req, res, next) => {
  try {
    const appointment = await Appointment.findById(req.params.id)
      .populate('business', 'name category address')
      .populate('user', 'name email');
    if (!appointment) {
      return res.status(404).json({ message: 'Appointment not found' });
    }
    const isOwner = appointment.user?._id?.toString() === req.user._id.toString();
    const isBusinessOwner = req.user.role === 'business' &&
      (await Business.exists({ _id: appointment.business?._id || appointment.business, owner: req.user._id }));
    // Phase 2: a barber may view appointments assigned to them.
    const isAssignedBarber = req.user.role === 'staff' &&
      String(appointment.business?._id || appointment.business) === String(req.user.business || '') &&
      String(appointment.staffId || '') === String(req.user.staffId || '');
    if (!isOwner && !isBusinessOwner && !isAssignedBarber && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Not authorized' });
    }
    res.json({ appointment });
  } catch (error) {
    next(error);
  }
};

exports.cancelAppointment = async (req, res, next) => {
  try {
    const appointment = await Appointment.findById(req.params.id);
    if (!appointment) {
      return res.status(404).json({ message: 'Appointment not found' });
    }

    const businessDoc = await Business.findById(appointment.business).select('name owner');
    const isOwner = appointment.user.toString() === req.user._id.toString();
    const isBusinessOwner = businessDoc && businessDoc.owner?.toString() === req.user._id.toString();
    if (!isOwner && !isBusinessOwner) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    appointment.status = 'cancelled';
    await appointment.save();

    const queue = await Queue.findOneAndUpdate(
      { appointment: req.params.id },
      { status: 'cancelled' },
      { new: true }
    );

    const customer = await User.findById(appointment.user);
    await notifyUser({
      user: customer,
      business: businessDoc,
      queue,
      appointment: appointment._id,
      type: 'cancelled',
      templateData: {
        businessName: businessDoc?.name || 'the business',
        tokenNumber: queue?.tokenNumber || appointment.tokenNumber,
      },
    });

    res.json({ appointment });
  } catch (error) {
    next(error);
  }
};

exports.rescheduleAppointment = async (req, res, next) => {
  try {
    const { date, timeSlot } = req.body;
    const appointment = await Appointment.findById(req.params.id);

    if (!appointment) {
      return res.status(404).json({ message: 'Appointment not found' });
    }
    const isOwner = appointment.user.toString() === req.user._id.toString();
    if (!isOwner) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    if (['cancelled', 'completed', 'checked_in', 'check_in_requested', 'skipped', 'no_show'].includes(appointment.status)) {
      return res.status(400).json({ message: 'Cannot reschedule a ' + appointment.status + ' appointment' });
    }

    const queue = await Queue.findOne({ appointment: appointment._id });
    if (queue && ['waiting', 'called', 'in_service'].includes(queue.status)) {
      return res.status(400).json({ message: 'Cannot reschedule while in the active queue' });
    }

    // Phase 2: reschedule must pass the same schedule/conflict checks as a
    // new booking (excluding itself). The assigned barber is kept; if that
    // barber no longer exists, "any barber" auto-assign picks a replacement.
    const businessFull = await Business.findById(appointment.business)
      .select('name services staff openingHours timeSlots isActive approvalStatus businessStatus appointmentSettings');
    if (businessFull) {
      const serviceDoc = (businessFull.services || []).find(
        (sv) => (appointment.serviceId && String(sv._id) === String(appointment.serviceId))
          || String(sv.name).trim().toLowerCase() === String(appointment.service || '').trim().toLowerCase()
      ) || null;
      const assignedStaff = appointment.staffId
        ? (businessFull.staff || []).find((m) => String(m._id) === String(appointment.staffId)) || null
        : null;
      const check = await checkBooking({
        business: businessFull,
        serviceDoc,
        staffDoc: assignedStaff,
        date: date || appointment.date,
        timeSlot: timeSlot || appointment.timeSlot,
        excludeAppointmentId: appointment._id,
      });
      if (!check.ok) {
        return res.status(check.status || 400).json({ message: check.message });
      }
      if (check.staffDoc) {
        appointment.staffId = check.staffDoc._id;
        appointment.staffName = check.staffDoc.name;
      }
    }

    appointment.date = date || appointment.date;
    appointment.timeSlot = timeSlot || appointment.timeSlot;
    appointment.status = 'confirmed';
    // Phase 0: a rescheduled booking holds no token; a fresh one is issued
    // atomically when the customer next enters the queue.
    appointment.tokenNumber = null;
    appointment.bookingType = isTodayIST(appointment.date) ? 'today' : 'advance';
    appointment.reminderSentAt = null;
    await appointment.save();

    if (queue && queue.status === 'waiting') {
      // Only a still-waiting entry is cancelled; completed/skipped history
      // is never resurrected into the live queue.
      queue.status = 'cancelled';
      await queue.save();
    }

    const businessDoc = await Business.findById(appointment.business).select('name');
    await notifyUser({
      user: req.user,
      business: businessDoc,
      queue,
      appointment: appointment._id,
      type: 'rescheduled',
      templateData: {
        businessName: businessDoc?.name || 'the business',
        date: formatDate(appointment.date),
        timeSlot: appointment.timeSlot,
      },
    });

    res.json({ appointment });
  } catch (error) {
    next(error);
  }
};

exports.checkinAppointment = async (req, res, next) => {
  try {
    const appointment = await Appointment.findById(req.params.id).populate('business', 'name avgServiceTime owner');
    if (!appointment) {
      return res.status(404).json({ message: 'Appointment not found' });
    }

    const isOwner = appointment.user.toString() === req.user._id.toString();
    if (!isOwner) {
      return res.status(403).json({ message: 'Not authorized' });
    }

    if (appointment.status === 'cancelled') {
      return res.status(400).json({ message: 'Cannot check in to a cancelled appointment' });
    }
    if (appointment.status === 'completed') {
      return res.status(400).json({ message: 'Appointment already completed' });
    }
    if (appointment.status === 'skipped') {
      return res.status(400).json({ message: 'This appointment was skipped' });
    }
    if (appointment.status === 'no_show') {
      return res.status(400).json({ message: 'This appointment was marked as no-show' });
    }
    if (appointment.status === 'check_in_requested') {
      return res.status(400).json({ message: 'Check-in request already sent. Waiting for business approval.' });
    }
    if (appointment.status === 'checked_in') {
      return res.status(400).json({ message: 'Already checked in' });
    }

    const isToday = dateKeyOf(appointment.date) === istDateKey();

    if (!isToday) {
      return res.status(400).json({
        message: 'Check-in is available on ' + appointment.date.toISOString().split('T')[0] + ' (appointment date)',
      });
    }

    if (appointment.timeSlot) {
      const parts = appointment.timeSlot.split(':').map(Number);
      const slotMinutes = parts[0] * 60 + parts[1];
      const currentMinutes = nowMinutesIST();

      if (currentMinutes < slotMinutes - CHECKIN_WINDOW_MINUTES) {
        const opensMin = slotMinutes - CHECKIN_WINDOW_MINUTES;
        const opensH = String(Math.floor(opensMin / 60)).padStart(2, '0');
        const opensM = String(opensMin % 60).padStart(2, '0');
        return res.status(400).json({
          message: 'Check-in for this appointment opens at ' + opensH + ':' + opensM + '. Please arrive around your appointment time.',
        });
      }
    }

    appointment.status = 'check_in_requested';
    appointment.checkInRequestedAt = new Date();
    await appointment.save();

    const businessDoc = appointment.business;

    if (businessDoc?.owner) {
      await createInAppNotification({
        user: { _id: businessDoc.owner },
        title: 'Check-in request',
        message: req.user.name + ' requested check-in (' + appointment.service + ')',
        type: 'appointment',
        data: {
          business: businessDoc._id,
          appointment: appointment._id,
          type: 'check_in_requested',
        },
      });
      emitToBusiness(businessDoc._id, 'booking-notification', {
        message: 'New check-in request',
        timestamp: new Date(),
      });
      emitToBusiness(businessDoc._id, 'queue-refresh', { refresh: true, timestamp: new Date() });
    }

    res.json({ appointment, message: 'Check-in request sent. Waiting for business approval.' });
  } catch (error) {
    next(error);
  }
};
