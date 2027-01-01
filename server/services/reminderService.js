const Appointment = require('../models/Appointment');
const Business = require('../models/Business');
const { notifyUser } = require('./notificationService');
const { getTodayRange, nowMinutesIST, dateKeyOf } = require('../utils/helpers');
const { normalizePhone } = require('./queueService');

const REMIND_AHEAD_MIN = 45;
const CHECK_INTERVAL_MS = 60 * 1000;

function slotToMinutes(timeSlot) {
  if (!timeSlot || typeof timeSlot !== 'string') return null;
  const [h, m] = timeSlot.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

async function sendAppointmentReminders() {
  try {
    const now = new Date();
    // Phase 0: IST day boundary + IST wall clock (single timezone source).
    const { start: startOfDay, end: endOfDay } = getTodayRange();

    const appointments = await Appointment.find({
      date: { $gte: startOfDay, $lte: endOfDay },
      status: { $in: ['pending', 'confirmed'] },
      reminderSentAt: null,
    })
      .populate('user', 'name email phone phoneVerified')
      .select('user business service date timeSlot customerPhone customerName');

    const nowMin = nowMinutesIST(now);

    for (const appointment of appointments) {
      const slotMin = slotToMinutes(appointment.timeSlot);
      if (slotMin === null) continue;
      const minutesUntil = slotMin - nowMin;
      if (minutesUntil <= 0 || minutesUntil > REMIND_AHEAD_MIN) continue;

      // Atomic claim: only the process that flips reminderSentAt from null
      // sends the reminder, so it is sent exactly once even if the scheduler
      // overlaps or multiple instances run.
      const claimed = await Appointment.findOneAndUpdate(
        { _id: appointment._id, reminderSentAt: null },
        { reminderSentAt: now },
        { new: true }
      );
      if (!claimed) continue;

      const business = await Business.findById(appointment.business).select('name');
      const guestPhone = normalizePhone(appointment.customerPhone);
      await notifyUser({
        // Guests have no account: remind the booking phone.
        user: guestPhone
          ? { _id: appointment.user?._id || undefined, phone: `+91${guestPhone}` }
          : appointment.user,
        business,
        queue: null,
        appointment: appointment._id,
        type: 'appointment_reminder',
        templateData: {
          businessName: business?.name || 'the business',
          date: dateKeyOf(appointment.date),
          timeSlot: appointment.timeSlot,
        },
      });
    }
  } catch (err) {
    console.error('Reminder scheduler error:', err.message);
  }
}

let timer = null;

function startReminderScheduler() {
  if (timer) return;
  timer = setInterval(sendAppointmentReminders, CHECK_INTERVAL_MS);
  timer.unref && timer.unref();
  sendAppointmentReminders();
}

module.exports = { startReminderScheduler, sendAppointmentReminders };
