const CustomerProfile = require('../models/CustomerProfile');
const Queue = require('../models/Queue');
const Appointment = require('../models/Appointment');
const Bill = require('../models/Bill');
const Payment = require('../models/Payment');
const User = require('../models/User');
const Review = require('../models/Review');
const Business = require('../models/Business');
const { normalizePhone, phoneVariants } = require('./queueService');

/**
 * Phase 5 customer profiles: aggregates, merge/link, reviews.
 *
 * Definitions (documented product rules):
 *  - visitCount: completed queue visits linked to the profile, plus
 *    standalone (no-queue) non-void bills — a retail-only purchase is a visit.
 *  - totalSpendPaise: money actually collected on non-void bills linked to
 *    the profile = advanceAdjustedPaise + amountPaidPaise. amountPaidPaise
 *    is already net of refunds (billingService.recomputeBill), so refunds
 *    and voids reduce spend; unpaid balance never counts.
 *  - lastVisitAt: latest completed-queue time or standalone bill time.
 *  - noShowCount: queue no-shows + appointment no-shows with no queue entry.
 * Aggregates are always recomputed from source records (idempotent), never
 * incremented — completing twice or refunding cannot double-count.
 */

function customerError(message, status = 400) {
  const err = new Error(message);
  err.status = status;
  return err;
}

const idOf = (v) => (v && v._id ? v._id : v);
const sameId = (a, b) => a != null && b != null && String(idOf(a)) === String(idOf(b));

function computeAggregates({ queueEntries = [], bills = [], appointments = [] } = {}) {
  const completed = queueEntries.filter((q) => q.status === 'completed');
  const standaloneBills = bills.filter((b) => b.status !== 'void' && !b.queue);
  const visitTimes = [
    ...completed.map((q) => q.completedAt || q.queueDate || q.createdAt),
    ...standaloneBills.map((b) => b.createdAt),
  ].filter(Boolean).map((d) => new Date(d).getTime()).filter((t) => !Number.isNaN(t));

  const totalSpendPaise = bills
    .filter((b) => b.status !== 'void')
    .reduce((sum, b) => sum + Math.max(0, (b.advanceAdjustedPaise || 0) + (b.amountPaidPaise || 0)), 0);

  const queueAppointmentIds = new Set(queueEntries.map((q) => q.appointment && String(idOf(q.appointment))).filter(Boolean));
  const noShowCount = queueEntries.filter((q) => q.status === 'no_show').length
    + appointments.filter((a) => a.status === 'no_show' && !queueAppointmentIds.has(String(a._id))).length;

  return {
    visitCount: completed.length + standaloneBills.length,
    totalSpendPaise,
    lastVisitAt: visitTimes.length ? new Date(Math.max(...visitTimes)) : null,
    noShowCount,
  };
}

async function rows(query) {
  let q = query;
  if (q && typeof q.lean === 'function') q = q.lean();
  return (await q) || [];
}

/** Recompute + persist aggregates for one profile from source records. */
async function recomputeProfile(profileId, models = {}) {
  if (!profileId) return null;
  const {
    CustomerProfileModel = CustomerProfile, QueueModel = Queue,
    BillModel = Bill, AppointmentModel = Appointment,
  } = models;
  const profile = await CustomerProfileModel.findById(profileId);
  if (!profile) return null;
  const [queueEntries, bills, appointments] = await Promise.all([
    rows(QueueModel.find({ customerProfile: profile._id })),
    rows(BillModel.find({ 'customer.profile': profile._id })),
    rows(AppointmentModel.find({ customerProfile: profile._id })),
  ]);
  const agg = computeAggregates({ queueEntries, bills, appointments });
  Object.assign(profile, agg);
  if (typeof profile.save === 'function') await profile.save();
  return profile;
}

/** Fire-and-forget safe wrapper: aggregates must never block billing/queue. */
async function recomputeProfileSafe(profileId, models) {
  try { return await recomputeProfile(profileId, models); } catch { return null; }
}

async function repoint(Model, filter, update) {
  if (typeof Model.updateMany === 'function') return Model.updateMany(filter, update);
  const docs = await rows(Model.find(filter));
  for (const doc of docs) { Object.assign(doc, update.$set || update); if (doc.save) await doc.save(); }
  return { modifiedCount: docs.length };
}

/**
 * Merge source profile into target (same business only). Repoints queue,
 * appointment, bill and payment history; combines notes/preferences/tags;
 * deletes the source; recomputes target aggregates. No history is lost.
 */
async function mergeProfiles({ businessId, sourceId, targetId, models = {} } = {}) {
  const {
    CustomerProfileModel = CustomerProfile, QueueModel = Queue,
    BillModel = Bill, AppointmentModel = Appointment, PaymentModel = Payment,
  } = models;
  if (sameId(sourceId, targetId)) throw customerError('Cannot merge a profile into itself');
  const [source, target] = await Promise.all([
    CustomerProfileModel.findById(sourceId),
    CustomerProfileModel.findById(targetId),
  ]);
  if (!source || !target) throw customerError('Customer profile not found', 404);
  if (!sameId(source.business, businessId) || !sameId(target.business, businessId)) {
    throw customerError('Profiles belong to a different business', 403);
  }
  if (source.user && target.user && !sameId(source.user, target.user)) {
    throw customerError('Profiles are linked to different registered users', 409);
  }
  await repoint(QueueModel, { customerProfile: source._id }, { $set: { customerProfile: target._id } });
  await repoint(AppointmentModel, { customerProfile: source._id }, { $set: { customerProfile: target._id } });
  await repoint(BillModel, { 'customer.profile': source._id }, { $set: { 'customer.profile': target._id } });
  await repoint(PaymentModel, { customerProfile: source._id }, { $set: { customerProfile: target._id } });

  target.user = target.user || source.user || null;
  target.phone = target.phone || source.phone || '';
  target.name = target.name || source.name;
  target.notes = [target.notes, source.notes].filter(Boolean).join('\n');
  target.preferences = [target.preferences, source.preferences].filter(Boolean).join('\n');
  target.tags = [...new Set([...(target.tags || []), ...(source.tags || [])])];
  if (typeof target.save === 'function') await target.save();

  if (typeof CustomerProfileModel.findByIdAndDelete === 'function') {
    await CustomerProfileModel.findByIdAndDelete(source._id);
  } else if (typeof source.deleteOne === 'function') {
    await source.deleteOne();
  }
  return recomputeProfile(target._id, models);
}

/**
 * Link a profile to the registered customer User with the same phone.
 * If another profile in this business already holds that user, merge it
 * into this (phone) profile so history stays in one place.
 */
async function linkProfileToRegisteredUser(profile, models = {}) {
  const { CustomerProfileModel = CustomerProfile, UserModel = User } = models;
  if (!profile || profile.user) return profile;
  const normalized = normalizePhone(profile.phone);
  if (!normalized) return profile;
  const user = await UserModel.findOne({ phone: { $in: phoneVariants(normalized) }, role: 'customer' });
  if (!user) return profile;
  const other = await CustomerProfileModel.findOne({ business: profile.business, user: user._id });
  if (other && !sameId(other._id, profile._id)) {
    return mergeProfiles({
      businessId: profile.business, sourceId: other._id, targetId: profile._id, models,
    });
  }
  profile.user = user._id;
  if (typeof profile.save === 'function') await profile.save();
  return profile;
}

// ---------------------------------------------------------------------------
// Reviews (Phase 5): once per completed visit, public, owner reply/hide.
// ---------------------------------------------------------------------------

function computeRating(reviews = []) {
  const visible = reviews.filter((r) => !r.isHidden);
  if (!visible.length) return { rating: 0, reviewCount: 0 };
  const avg = visible.reduce((s, r) => s + (r.rating || 0), 0) / visible.length;
  return { rating: Math.round(avg * 10) / 10, reviewCount: visible.length };
}

async function refreshBusinessRating(businessId, models = {}) {
  const { ReviewModel = Review, BusinessModel = Business } = models;
  const reviews = await rows(ReviewModel.find({ business: businessId }));
  const { rating, reviewCount } = computeRating(reviews);
  const business = await BusinessModel.findById(businessId);
  if (business) {
    business.rating = rating;
    business.reviewCount = reviewCount;
    if (typeof business.save === 'function') await business.save();
  }
  return { rating, reviewCount };
}

/**
 * Submit a review for a completed visit. Visit is identified by queueId
 * and/or appointmentId; it must be completed and belong to the reviewer.
 * Guest identity: the booking phone must match the visit (wrong phone
 * answers 404, same as an unknown visit — no existence leak). Legacy
 * `user` identity is still accepted for pre-guest records. One review
 * per visit (visitKey unique + explicit check).
 */
async function submitReview({ user, phone, name, queueId, appointmentId, rating, comment, models = {} } = {}) {
  const {
    ReviewModel = Review, QueueModel = Queue, AppointmentModel = Appointment,
    CustomerProfileModel = CustomerProfile,
  } = models;
  const value = Number(rating);
  if (!Number.isInteger(value) || value < 1 || value > 5) {
    throw customerError('Rating must be a whole number from 1 to 5');
  }
  if (!queueId && !appointmentId) throw customerError('A completed visit is required to review');

  let queue = null;
  let appointment = null;
  if (queueId) queue = await QueueModel.findById(queueId);
  if (appointmentId) appointment = await AppointmentModel.findById(appointmentId);
  if (queue && !appointment && queue.appointment) {
    appointment = await AppointmentModel.findById(idOf(queue.appointment));
  }
  if (!queue && !appointment) throw customerError('Visit not found', 404);

  if (phone !== undefined && phone !== null && phone !== '') {
    const normalized = normalizePhone(phone);
    let profile = null;
    const profileId = (queue && queue.customerProfile) || (appointment && appointment.customerProfile);
    if (profileId) {
      try { profile = await CustomerProfileModel.findById(idOf(profileId)); } catch { profile = null; }
    }
    const visitPhones = [queue?.phone, appointment?.customerPhone, profile?.phone]
      .map((p) => normalizePhone(p))
      .filter(Boolean);
    if (!normalized || !visitPhones.includes(normalized)) {
      throw customerError('Visit not found', 404);
    }
  } else {
    const ownerId = (queue && queue.user) || (appointment && appointment.user);
    if (!user || !sameId(ownerId, user._id)) {
      throw customerError('You can only review your own visit', 403);
    }
  }
  const completed = (queue && queue.status === 'completed')
    || (appointment && appointment.status === 'completed');
  if (!completed) throw customerError('You can review after your visit is completed', 409);

  const visitKey = queue ? `queue:${queue._id}` : `appointment:${appointment._id}`;
  const existing = await ReviewModel.findOne({ visitKey });
  if (existing) throw customerError('You have already reviewed this visit', 409);

  const businessId = (queue && queue.business) || appointment.business;
  try {
    const review = await ReviewModel.create({
      user: user?._id || null,
      customerName: String(name || queue?.walkInName || appointment?.customerName || '').trim().slice(0, 80),
      customerProfile: (queue && queue.customerProfile) || (appointment && appointment.customerProfile) || null,
      business: businessId,
      rating: value,
      comment: String(comment || '').trim().slice(0, 1000),
      appointment: appointment ? appointment._id : null,
      queue: queue ? queue._id : null,
      bill: queue && queue.bill ? idOf(queue.bill) : null,
      barberId: (queue && queue.staffId) || (appointment && appointment.staffId) || null,
      barberName: (queue && queue.staffName) || (appointment && appointment.staffName) || '',
      visitKey,
    });
    await refreshBusinessRating(businessId, models).catch(() => {});
    return review;
  } catch (err) {
    if (err.code === 11000) throw customerError('You have already reviewed this visit', 409);
    throw err;
  }
}

module.exports = {
  customerError,
  computeAggregates,
  recomputeProfile,
  recomputeProfileSafe,
  mergeProfiles,
  linkProfileToRegisteredUser,
  computeRating,
  refreshBusinessRating,
  submitReview,
};
