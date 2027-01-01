const Queue = require('../models/Queue');
const Appointment = require('../models/Appointment');
const Business = require('../models/Business');
const { getTodayRange, istDateKey, nowMinutesIST, minutesToTime } = require('../utils/helpers');
const { createQueueEntry } = require('../services/tokenService');
const { queueSnapshotFromAppointment } = require('../services/snapshotService');
const { notifyUser } = require('../services/notificationService');
const { computeQueueState, estimateWaitMinutes } = require('../services/etaService');
const { broadcastQueueRefresh } = require('../socket/queueHandler');
const { pickAvailableStaff } = require('../services/availabilityService');
const {
  tokenLabel, decorateEntry, checkQueueEntryAllowed, findOrCreateCustomerProfile,
} = require('../services/queueService');
const { appointmentDateTimeIST } = require('../utils/helpers');

function lateInfo(appointment, business, now = new Date()) {
  if (!appointment?.date || !appointment?.timeSlot) return { late: false, lateByMin: 0 };
  const slot = appointmentDateTimeIST(appointment.date, appointment.timeSlot);
  if (!slot) return { late: false, lateByMin: 0 };
  const grace = Number(business?.appointmentSettings?.gracePeriodMin ?? 10) || 0;
  const lateByMin = Math.floor((now.getTime() - slot.getTime()) / 60000) - grace;
  return lateByMin > 0 ? { late: true, lateByMin } : { late: false, lateByMin: 0 };
}

exports.joinQueue = async (req, res, next) => {
  try {
    const { business, appointment: appointmentId } = req.body;
    const { start, end } = getTodayRange();

    let appt = null;
    if (appointmentId) {
      appt = await Appointment.findById(appointmentId);
      if (!appt || appt.user.toString() !== req.user._id.toString()) {
        return res.status(403).json({ message: 'Not authorized for this appointment' });
      }
      if (business && String(appt.business) !== String(business)) {
        return res.status(400).json({ message: 'Appointment does not belong to this business' });
      }
      if (['cancelled', 'completed', 'skipped', 'no_show'].includes(appt.status)) {
        return res.status(400).json({ message: `Cannot join the queue for a ${appt.status} appointment` });
      }
      const existing = await Queue.findOne({
        appointment: appointmentId,
        status: { $in: ['waiting', 'called', 'in_service'] },
      });
      if (existing) {
        return res.status(400).json({ message: 'This booking is already in the live queue' });
      }
    }

    const businessDoc = await Business.findById(business).select('name avgServiceTime staff services openingHours timeSlots isActive approvalStatus businessStatus appointmentSettings settings queueSettings');
    if (!businessDoc) {
      return res.status(404).json({ message: 'Business not found' });
    }

    // Phase 2: auto-assign a barber at check-in for legacy unassigned bookings.
    if (appt && !appt.staffId) {
      const serviceDoc = (businessDoc.services || []).find(
        (sv) => (appt.serviceId && String(sv._id) === String(appt.serviceId))
          || String(sv.name).trim().toLowerCase() === String(appt.service || '').trim().toLowerCase()
      ) || null;
      const picked = await pickAvailableStaff(businessDoc, istDateKey(), minutesToTime(Math.min(nowMinutesIST() + 1, 1439)), {
        serviceDoc,
        serviceId: serviceDoc?._id,
        serviceDuration: appt.durationSnapshot || serviceDoc?.duration,
        excludeAppointmentId: appt._id,
      }).catch(() => null);
      if (picked) {
        appt.staffId = picked._id;
        appt.staffName = picked.name;
        await appt.save();
      }
    }

    // Phase 3: pause/caps gate + customer-profile link + late flag.
    const profile = await findOrCreateCustomerProfile({
      businessId: businessDoc._id,
      name: req.user?.name || appt?.customerName || '',
      phone: req.user?.phone || appt?.customerPhone || '',
      userId: req.user._id,
    });
    const gate = await checkQueueEntryAllowed({
      business: businessDoc,
      identity: { user: req.user._id, phone: req.user?.phone || appt?.customerPhone || '', customerProfile: profile?._id },
    });
    if (!gate.ok) return res.status(gate.status).json({ message: gate.message });
    const late = lateInfo(appt, businessDoc);

    const waitingCount = await Queue.countDocuments({
      business,
      queueDate: { $gte: start, $lte: end },
      status: { $in: ['waiting', 'called', 'in_service'] },
    });

    const { queue, tokenNumber } = await createQueueEntry({
      business,
      user: req.user._id,
      appointment: appointmentId,
      ...queueSnapshotFromAppointment(appt),
      customerProfile: profile?._id || appt?.customerProfile || null,
      phone: req.user?.phone || appt?.customerPhone || '',
      checkedInLate: late.late,
      lateByMin: late.lateByMin,
      queueDate: start,
      status: 'waiting',
      position: waitingCount + 1,
      estimatedWaitTime: estimateWaitMinutes(waitingCount, businessDoc),
    });

    if (appointmentId) {
      await Appointment.findByIdAndUpdate(appointmentId, {
        tokenNumber, status: 'checked_in', checkedInAt: new Date(),
        checkedInLate: late.late, lateByMin: late.lateByMin,
        ...(profile ? { customerProfile: profile._id } : {}),
      });
    }

    await notifyUser({
      user: req.user,
      business: businessDoc,
      queue,
      appointment: appointmentId,
      type: 'booking_confirmed',
      templateData: {
        businessName: businessDoc?.name || 'the business',
        tokenNumber: tokenLabel(businessDoc, tokenNumber),
        peopleAhead: waitingCount,
        waitTime: estimateWaitMinutes(waitingCount, businessDoc),
      },
    });

    await broadcastQueueRefresh(business);

    res.status(201).json({ queue: decorateEntry(queue, businessDoc), late });
  } catch (error) {
    next(error);
  }
};

exports.getMyQueue = async (req, res, next) => {
  try {
    const { start, end } = getTodayRange();
    const queues = await Queue.find({
      user: req.user._id,
      queueDate: { $gte: start, $lte: end },
      status: { $ne: 'cancelled' },
    })
      .populate('business', 'name category avgServiceTime openingHours timeSlots settings queueSettings')
      .populate('appointment', 'service timeSlot staffName checkedInAt expectedStartTime expectedEndTime')
      .sort({ tokenNumber: 1 });

    // Use the same ETA engine the business dashboard sees.
    const businessIds = [...new Set(queues.map((q) => String(q.business?._id)).filter(Boolean))];
    const states = await Promise.all(businessIds.map((id) => computeQueueState(id).catch(() => null)));
    const liveByQueue = new Map();
    for (const s of states) {
      if (!s) continue;
      for (const e of s.queue || []) liveByQueue.set(String(e.queueId), e);
    }

    const queuesWithPosition = queues.map((q) => {
      const live = liveByQueue.get(String(q._id));
      const isActive = ['waiting', 'called', 'in_service'].includes(q.status);
      return {
        ...decorateEntry(q, q.business),
        position: live?.position ?? (q.position || null),
        peopleAhead: live?.peopleAhead ?? null,
        estimatedWaitTime: live?.etaMinutes ?? q.estimatedWaitTime,
        currentToken: live?.currentToken ?? null,
        beingServedCount: live?.beingServedCount ?? null,
        activeStaff: live?.activeStaff ?? null,
        isOpen: live?.isOpen ?? null,
        queuePaused: live?.queuePaused ?? false,
        currentTokenLabel: live?.currentTokenLabel ?? null,
        service: q.appointment?.service || null,
        staffName: q.staffName || q.appointment?.staffName || null,
        timeSlot: q.appointment?.timeSlot || null,
        checkedInAt: q.appointment?.checkedInAt || null,
        isActive,
      };
    });

    res.json({ queues: queuesWithPosition });
  } catch (error) {
    next(error);
  }
};

exports.getQueueStatus = async (req, res, next) => {
  try {
    const queue = await Queue.findById(req.params.id)
      .populate('business', 'name avgServiceTime owner settings queueSettings');
    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }
    // Phase 0 ownership: only the customer, the owning business, or an admin
    // may read a queue entry's status.
    const isCustomer = queue.user && String(queue.user) === String(req.user._id);
    const isBusinessOwner = queue.business?.owner && String(queue.business.owner) === String(req.user._id);
    // Phase 2: a barber may view queue entries assigned to them.
    const isAssignedBarber = req.user.role === 'staff' &&
      String(queue.business?._id || queue.business) === String(req.user.business || '') &&
      String(queue.staffId || '') === String(req.user.staffId || '');
    if (!isCustomer && !isBusinessOwner && !isAssignedBarber && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Not authorized' });
    }

    const state = await computeQueueState(queue.business);
    const live = (state.queue || []).find((e) => String(e.queueId) === String(queue._id));

    res.json({
      queue: decorateEntry(queue, queue.business),
      peopleAhead: live?.peopleAhead ?? null,
      currentToken: state.currentToken || null,
      currentTokenLabel: state.currentTokenLabel || null,
      queuePaused: Boolean(state.queuePaused),
      estimatedWaitTime: live?.etaMinutes ?? null,
      isOpen: state.isOpen,
      activeStaff: state.activeStaff,
      beingServed: state.beingServed,
    });
  } catch (error) {
    next(error);
  }
};

exports.getQueueScan = async (req, res, next) => {
  try {
    const queue = await Queue.findById(req.params.id)
      .populate('business', 'name category address phone avgServiceTime settings queueSettings')
      .populate('appointment', 'service timeSlot staffName');

    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }

    const state = await computeQueueState(queue.business._id);
    const live = (state.queue || []).find((e) => String(e.queueId) === String(queue._id));

    res.json({
      queue: {
        _id: queue._id,
        tokenNumber: queue.tokenNumber,
        tokenLabel: tokenLabel(queue.business, queue.tokenNumber),
        status: queue.status,
        businessName: queue.business?.name || 'Business',
        businessCategory: queue.business?.category || '',
        businessAddress: queue.business?.address || '',
        serviceName: queue.appointment?.service || '',
        staffName: queue.appointment?.staffName || '',
        currentToken: state.currentToken || null,
        currentTokenLabel: state.currentTokenLabel || null,
        queuePaused: Boolean(state.queuePaused),
        peopleAhead: live?.peopleAhead ?? null,
        position: live?.position ?? null,
        estimatedWaitTime: live?.etaMinutes ?? null,
        isOpen: state.isOpen,
        lastUpdated: state.computedAt || queue.updatedAt || queue.createdAt,
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.leaveQueue = async (req, res, next) => {
  try {
    const queue = await Queue.findById(req.params.id);
    if (!queue) {
      return res.status(404).json({ message: 'Queue not found' });
    }
    if (queue.user?.toString() !== req.user._id.toString()) {
      return res.status(403).json({ message: 'Not authorized' });
    }
    if (!['waiting', 'called'].includes(queue.status)) {
      return res.status(400).json({ message: `Cannot leave the queue while ${queue.status.replace('_', ' ')}` });
    }

    queue.status = 'cancelled';
    await queue.save();

    if (queue.appointment) {
      await Appointment.findByIdAndUpdate(queue.appointment, { status: 'cancelled' });
    }

    const businessDoc = await Business.findById(queue.business).select('name');
    await notifyUser({
      user: req.user,
      business: businessDoc,
      queue,
      appointment: queue.appointment,
      type: 'cancelled',
      templateData: {
        businessName: businessDoc?.name || 'the business',
        tokenNumber: queue.tokenNumber,
      },
    });

    await broadcastQueueRefresh(queue.business);

    res.json({ queue });
  } catch (error) {
    next(error);
  }
};
