const Appointment = require('../models/Appointment');
const {
  timeToMinutes,
  minutesToTime,
  dayRangeForDateKey,
  weekdayNameForDateKey,
  istDateKey,
  nowMinutesIST,
  dateKeyOf,
} = require('../utils/helpers');

// ---------------------------------------------------------------------------
// Phase 2 availability + conflict engine (revived/corrected).
//
// Single source of truth for service<->barber assignment is
// Business.staff[].services. Legacy note: a barber with an EMPTY services
// list is treated as offering every service (pre-Phase-2 staff were created
// before assignment existed); a non-empty list restricts to those services.
// Deactivate a barber to take them out of booking entirely.
//
// A booking range is [timeSlot, timeSlot + service duration). It must fit
// inside business hours and the barber's day window, must not overlap the
// barber's break, holiday/off day, or another active appointment for the
// same barber. "Any barber" picks the least-booked free qualified barber;
// if none is free the booking is rejected (never silently double-booked).
// Businesses with no staff configured keep legacy salon capacity of 1.
// ---------------------------------------------------------------------------

const DAY_INDEX_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const ACTIVE_STATUSES = ['pending', 'confirmed', 'check_in_requested', 'checked_in'];
const DEFAULT_SERVICE_DURATION = 30;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function getDateRange(dateStr) {
  const start = new Date(`${dateStr}T00:00:00.000Z`);
  const end = new Date(`${dateStr}T23:59:59.999Z`);
  return { start, end };
}

function dayNameForDate(dateStr) {
  return weekdayNameForDateKey(dateKeyOf(dateStr));
}

function normalizeDay(value) {
  if (!value) return null;
  return String(value).trim().toLowerCase();
}

// { state: 'open', openMin, closeMin } | { state: 'closed' } | { state: 'unconfigured' }
function businessWindowState(business, dateKey) {
  const dayName = weekdayNameForDateKey(dateKey);
  const hours = Array.isArray(business?.openingHours) ? business.openingHours : [];
  const entry = hours.find((h) => h && normalizeDay(h.day) === dayName);
  if (entry) {
    if (entry.closed) return { state: 'closed' };
    const openMin = timeToMinutes(entry.open);
    const closeMin = timeToMinutes(entry.close);
    if (openMin === null || closeMin === null || closeMin <= openMin) return { state: 'closed' };
    return { state: 'open', openMin, closeMin };
  }
  if (business?.timeSlots?.open && business?.timeSlots?.close) {
    const openMin = timeToMinutes(business.timeSlots.open);
    const closeMin = timeToMinutes(business.timeSlots.close);
    if (openMin === null || closeMin === null || closeMin <= openMin) return { state: 'closed' };
    return { state: 'open', openMin, closeMin };
  }
  return { state: 'unconfigured' };
}

function getBusinessWindow(business, dateStr) {
  const w = businessWindowState(business, dateKeyOf(dateStr));
  return w.state === 'open' ? { openMin: w.openMin, closeMin: w.closeMin } : null;
}

function isHoliday(staffDoc, dateKey) {
  return (staffDoc?.holidays || []).some((h) => dateKeyOf(h) === dateKey);
}

// Staff day window, or null when the barber is off / on holiday that date.
// Returns undefined only when no staff member was given.
function getStaffWindow(staffDoc, dateStr) {
  if (!staffDoc) return undefined;
  const dateKey = dateKeyOf(dateStr);
  if (isHoliday(staffDoc, dateKey)) return null;
  const day = staffDoc.availability?.[weekdayNameForDateKey(dateKey)];
  if (!day || day.off) return null;
  const openMin = timeToMinutes(day.open);
  const closeMin = timeToMinutes(day.close);
  if (openMin === null || closeMin === null || closeMin <= openMin) return null;
  return { openMin, closeMin };
}

function breakRange(staffDoc, dateKey) {
  const day = staffDoc?.availability?.[weekdayNameForDateKey(dateKey)];
  if (!day?.breakStart || !day?.breakEnd) return null;
  const start = timeToMinutes(day.breakStart);
  const end = timeToMinutes(day.breakEnd);
  if (start === null || end === null || end <= start) return null;
  return { start, end };
}

function rangesOverlap(a, b) {
  return a.start < b.end && b.start < a.end;
}

function staffOffersService(staffDoc, serviceId) {
  if (!serviceId) return true;
  const assigned = (staffDoc?.services || []).map((id) => String(id));
  if (assigned.length === 0) return true; // legacy: unassigned = offers all
  return assigned.includes(String(serviceId));
}

function qualifiedStaff(business, serviceId) {
  return (business?.staff || []).filter(
    (s) => s && s.isActive !== false && staffOffersService(s, serviceId)
  );
}

async function getBookedRanges(business, dateKey, opts = {}) {
  const AppointmentModel = opts.AppointmentModel || Appointment;
  const { start, end } = dayRangeForDateKey(dateKey);
  const match = {
    business: business._id,
    date: { $gte: start, $lte: end },
    status: { $in: ACTIVE_STATUSES },
  };
  let query = AppointmentModel.find(match);
  if (query && typeof query.select === 'function') {
    query = query.select('timeSlot service serviceId durationSnapshot staffId');
  }
  if (query && typeof query.lean === 'function') query = query.lean();
  const rows = await query;
  return (rows || [])
    .filter((r) => !opts.excludeAppointmentId || String(r._id) !== String(opts.excludeAppointmentId))
    .map((r) => {
      const startMin = timeToMinutes(r.timeSlot);
      if (startMin === null) return null;
      let duration = Number(r.durationSnapshot) > 0 ? Number(r.durationSnapshot) : null;
      if (!duration) {
        const svc = (business?.services || []).find(
          (s) => (r.serviceId && String(s._id) === String(r.serviceId))
            || String(s.name).trim().toLowerCase() === String(r.service || '').trim().toLowerCase()
        );
        duration = svc && Number(svc.duration) > 0 ? Number(svc.duration) : DEFAULT_SERVICE_DURATION;
      }
      return { start: startMin, end: startMin + duration, staffId: r.staffId ? String(r.staffId) : null };
    })
    .filter(Boolean);
}

// Pure schedule check for one barber + range (no DB): window/break/holiday.
function staffScheduleOk(business, staffDoc, dateKey, range) {
  if (!staffDoc || staffDoc.isActive === false) return { ok: false, message: 'This barber is not available' };
  if (isHoliday(staffDoc, dateKey)) return { ok: false, message: `${staffDoc.name} is on leave on this date` };
  const staffWindow = getStaffWindow(staffDoc, dateKey);
  if (!staffWindow) return { ok: false, message: `${staffDoc.name} is off on this date` };
  if (range.start < staffWindow.openMin || range.end > staffWindow.closeMin) {
    return { ok: false, message: `Outside ${staffDoc.name}'s working hours` };
  }
  const brk = breakRange(staffDoc, dateKey);
  if (brk && rangesOverlap(range, brk)) {
    return { ok: false, message: `${staffDoc.name} is on a break at this time` };
  }
  return { ok: true };
}

function staffConflict(booked, staffDoc, range) {
  return booked.some((b) => b.staffId === String(staffDoc._id) && rangesOverlap(b, range));
}

/**
 * Validate a booking and resolve the barber.
 * Returns { ok:true, staffDoc|null } or { ok:false, status, message }.
 * staffDoc null only for businesses with no staff configured (capacity 1).
 */
async function checkBooking({ business, serviceDoc, staffDoc, date, timeSlot, excludeAppointmentId, AppointmentModel }) {
  if (!business) return { ok: false, status: 404, message: 'Business not found' };
  if (business.isActive === false || (business.approvalStatus && business.approvalStatus !== 'approved')) {
    return { ok: false, status: 400, message: 'This business is not accepting bookings right now' };
  }
  if (business.businessStatus && business.businessStatus !== 'active') {
    return { ok: false, status: 400, message: 'This business is temporarily closed for bookings' };
  }
  if (serviceDoc && serviceDoc.isAvailable === false) {
    return { ok: false, status: 400, message: 'This service is not available' };
  }

  const dateKey = dateKeyOf(date);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || Number.isNaN(Date.parse(`${dateKey}T00:00:00Z`))) {
    return { ok: false, status: 400, message: 'A valid booking date is required' };
  }
  if (!TIME_RE.test(String(timeSlot || ''))) {
    return { ok: false, status: 400, message: 'A valid time slot (HH:MM) is required' };
  }
  const todayKey = istDateKey();
  if (dateKey < todayKey) {
    return { ok: false, status: 400, message: 'Cannot book a date in the past' };
  }
  const settings = business.appointmentSettings || {};
  if (settings.advanceBookingEnabled === false && dateKey > todayKey) {
    return { ok: false, status: 400, message: 'Advance booking is not enabled for this business' };
  }
  const maxAdvance = Number(settings.maxAdvanceBookingDays);
  if (Number.isFinite(maxAdvance) && maxAdvance > 0) {
    const diffDays = Math.round((Date.parse(`${dateKey}T00:00:00Z`) - Date.parse(`${todayKey}T00:00:00Z`)) / 86400000);
    if (diffDays > maxAdvance) {
      return { ok: false, status: 400, message: `Bookings open only ${maxAdvance} days in advance` };
    }
  }

  const duration = serviceDoc && Number(serviceDoc.duration) > 0
    ? Number(serviceDoc.duration)
    : DEFAULT_SERVICE_DURATION;
  const startMin = timeToMinutes(timeSlot);
  const range = { start: startMin, end: startMin + duration };

  if (dateKey === todayKey && startMin <= nowMinutesIST()) {
    return { ok: false, status: 400, message: 'This time slot has already passed' };
  }

  const bw = businessWindowState(business, dateKey);
  if (bw.state === 'closed') {
    return { ok: false, status: 400, message: 'The business is closed on this date' };
  }
  // Unconfigured hours keep the legacy 09:00-18:00 grid the slots UI used.
  const window = bw.state === 'open' ? bw : { openMin: 9 * 60, closeMin: 18 * 60 };
  if (range.start < window.openMin || range.end > window.closeMin) {
    return { ok: false, status: 400, message: 'This time is outside business hours' };
  }

  const booked = await getBookedRanges(business, dateKey, { excludeAppointmentId, AppointmentModel });
  const serviceId = serviceDoc?._id;

  if (staffDoc) {
    if (!staffOffersService(staffDoc, serviceId)) {
      return { ok: false, status: 400, message: `${staffDoc.name} does not offer this service` };
    }
    const schedule = staffScheduleOk(business, staffDoc, dateKey, range);
    if (!schedule.ok) return { ok: false, status: 400, message: schedule.message };
    if (staffConflict(booked, staffDoc, range)) {
      return { ok: false, status: 409, message: `${staffDoc.name} is already booked at this time` };
    }
    return { ok: true, staffDoc };
  }

  // "Any barber": least-booked free qualified barber wins.
  const candidates = qualifiedStaff(business, serviceId);
  if (candidates.length === 0) {
    if ((business.staff || []).length === 0) {
      // No barbers configured: legacy single-capacity behaviour.
      if (booked.some((b) => rangesOverlap(b, range))) {
        return { ok: false, status: 409, message: 'This time slot is already booked' };
      }
      return { ok: true, staffDoc: null };
    }
    return { ok: false, status: 400, message: 'No barber offers this service' };
  }
  const free = candidates
    .filter((s) => staffScheduleOk(business, s, dateKey, range).ok && !staffConflict(booked, s, range))
    .map((s) => ({ staff: s, count: booked.filter((b) => b.staffId === String(s._id)).length }))
    .sort((a, b) => a.count - b.count || String(a.staff.name).localeCompare(String(b.staff.name)));
  if (free.length === 0) {
    return { ok: false, status: 409, message: 'No barber is available at this time. Please pick another slot.' };
  }
  return { ok: true, staffDoc: free[0].staff };
}

// Slot grid for the booking UI: every interval slot in business hours with
// availability for the chosen barber (or any qualified barber).
async function getSlotGrid(business, dateStr, staffDoc, opts = {}) {
  const dateKey = dateKeyOf(dateStr);
  const duration = opts.serviceDuration && Number(opts.serviceDuration) > 0
    ? Number(opts.serviceDuration)
    : DEFAULT_SERVICE_DURATION;
  const interval = business?.timeSlots?.interval || 30;
  const bw = businessWindowState(business, dateKey);
  if (bw.state === 'closed') return [];
  const window = bw.state === 'open' ? bw : { openMin: 9 * 60, closeMin: 18 * 60 };

  const booked = await getBookedRanges(business, dateKey, opts);
  const todayKey = istDateKey();
  const candidates = staffDoc ? [staffDoc] : qualifiedStaff(business, opts.serviceId);
  const noStaffConfigured = (business?.staff || []).length === 0;

  const slots = [];
  for (let t = window.openMin; t + duration <= window.closeMin; t += interval) {
    const range = { start: t, end: t + duration };
    let available = !(dateKey < todayKey || (dateKey === todayKey && t <= nowMinutesIST()));
    if (available && staffDoc) {
      available = staffOffersService(staffDoc, opts.serviceId)
        && staffScheduleOk(business, staffDoc, dateKey, range).ok
        && !staffConflict(booked, staffDoc, range);
    } else if (available && noStaffConfigured) {
      available = !booked.some((b) => rangesOverlap(b, range));
    } else if (available) {
      available = candidates.some(
        (s) => staffScheduleOk(business, s, dateKey, range).ok && !staffConflict(booked, s, range)
      );
    }
    slots.push({ time: minutesToTime(t), available });
  }
  return slots;
}

async function getAvailableSlots(business, dateStr, staffDoc, opts = {}) {
  const grid = await getSlotGrid(business, dateStr, staffDoc, opts);
  return grid.filter((s) => s.available).map((s) => s.time);
}

async function isSlotAvailable(business, dateStr, timeSlot, staffDoc, opts = {}) {
  const result = await checkBooking({
    business,
    serviceDoc: opts.serviceDoc || (opts.serviceId ? { _id: opts.serviceId, duration: opts.serviceDuration } : null),
    staffDoc: staffDoc || null,
    date: dateStr,
    timeSlot,
    excludeAppointmentId: opts.excludeAppointmentId,
    AppointmentModel: opts.AppointmentModel,
  });
  return result.ok ? { ok: true, staffDoc: result.staffDoc } : { ok: false, message: result.message, status: result.status };
}

async function pickAvailableStaff(business, dateStr, timeSlot, opts = {}) {
  const result = await checkBooking({
    business,
    serviceDoc: opts.serviceDoc || (opts.serviceId ? { _id: opts.serviceId, duration: opts.serviceDuration } : null),
    staffDoc: null,
    date: dateStr,
    timeSlot,
    excludeAppointmentId: opts.excludeAppointmentId,
    AppointmentModel: opts.AppointmentModel,
  });
  return result.ok ? result.staffDoc : null;
}

module.exports = {
  ACTIVE_STATUSES,
  getDateRange,
  dayNameForDate,
  businessWindowState,
  getBusinessWindow,
  getStaffWindow,
  isHoliday,
  staffOffersService,
  qualifiedStaff,
  getBookedRanges,
  staffScheduleOk,
  checkBooking,
  getSlotGrid,
  getAvailableSlots,
  isSlotAvailable,
  pickAvailableStaff,
};
