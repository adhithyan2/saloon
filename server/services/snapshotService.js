const { rupeesToPaise } = require('../utils/money');

/**
 * Snapshot helpers (Phase 1): copy service/barber/price facts onto
 * Appointment and Queue documents at booking / queue-entry time, so later
 * edits to Business.services[] / staff[] never rewrite history.
 */
function snapshotFromService(serviceDoc) {
  if (!serviceDoc) return {};
  return {
    serviceId: serviceDoc._id,
    serviceName: serviceDoc.name || '',
    priceSnapshot: Number(serviceDoc.price) || 0, // rupees, legacy field
    priceSnapshotPaise: rupeesToPaise(serviceDoc.price),
    durationSnapshot: Number(serviceDoc.duration) || undefined,
  };
}

// Queue-entry snapshot derived from an appointment's booking snapshot.
function queueSnapshotFromAppointment(appointment) {
  if (!appointment) return {};
  return {
    serviceId: appointment.serviceId || null,
    serviceName: appointment.serviceName || appointment.service || '',
    // Haircut-style snapshot carries over to the queue entry.
    styleId: appointment.styleId || '',
    styleName: appointment.styleName || '',
    styleImage: appointment.styleImage || '',
    priceSnapshotPaise: appointment.priceSnapshotPaise != null
      ? appointment.priceSnapshotPaise
      : (appointment.priceSnapshot != null ? rupeesToPaise(appointment.priceSnapshot) : undefined),
    durationSnapshot: appointment.durationSnapshot,
    staffId: appointment.staffId || null,
    staffName: appointment.staffName || '',
    phone: appointment.customerPhone || '',
    customerProfile: appointment.customerProfile || null,
    source: appointment.source || 'online',
    // Phase 3: slot snapshot for appointment_priority ordering.
    appointmentDate: appointment.date || null,
    appointmentTimeSlot: appointment.timeSlot || '',
  };
}

module.exports = { snapshotFromService, queueSnapshotFromAppointment };
