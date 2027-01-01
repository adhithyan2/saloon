const CustomerProfile = require('../models/CustomerProfile');
const Queue = require('../models/Queue');
const Appointment = require('../models/Appointment');
const Bill = require('../models/Bill');
const Review = require('../models/Review');
const { normalizePhone, phoneVariants } = require('../services/queueService');
const {
  recomputeProfile, mergeProfiles, linkProfileToRegisteredUser,
  submitReview, refreshBusinessRating,
} = require('../services/customerService');

/**
 * Phase 5: salon customer directory + profile history (owner-only;
 * barbers get only the minimal repeat-customer hint via lookup),
 * owner review reply/hide, and customer post-visit review submission.
 */

function fail(res, err) {
  if (err && err.status) return res.status(err.status).json({ message: err.message });
  throw err;
}

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function profileView(p) {
  const obj = typeof p.toObject === 'function' ? p.toObject() : { ...p };
  return obj;
}

async function loadOwnProfile(req, res) {
  const profile = await CustomerProfile.findById(req.params.id);
  if (!profile) { res.status(404).json({ message: 'Customer not found' }); return null; }
  if (String(profile.business) !== String(req.business._id)) {
    res.status(403).json({ message: 'Not authorized for this customer' });
    return null;
  }
  return profile;
}

// GET /business/customers?search=&sort=recent|spend|visits|name&page=&limit=
exports.listCustomers = async (req, res, next) => {
  try {
    const page = Math.max(1, parseInt(req.query.page, 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit, 10) || 20));
    const filter = { business: req.business._id };
    const search = String(req.query.search || '').trim();
    if (search) {
      const digits = search.replace(/\D/g, '');
      filter.$or = [{ name: { $regex: escapeRegex(search), $options: 'i' } }];
      if (digits) filter.$or.push({ phone: { $regex: escapeRegex(digits) } });
    }
    const sorts = {
      recent: { lastVisitAt: -1, updatedAt: -1 },
      spend: { totalSpendPaise: -1 },
      visits: { visitCount: -1 },
      name: { name: 1 },
    };
    const sort = sorts[req.query.sort] || sorts.recent;
    const [total, customers] = await Promise.all([
      CustomerProfile.countDocuments(filter),
      CustomerProfile.find(filter).sort(sort).skip((page - 1) * limit).limit(limit),
    ]);
    res.json({
      customers: customers.map(profileView),
      page, limit, total, totalPages: Math.max(1, Math.ceil(total / limit)),
    });
  } catch (err) { next(err); }
};

// GET /business/customers/lookup?phone= — repeat-customer hint (owner/barber).
exports.lookupCustomer = async (req, res, next) => {
  try {
    const normalized = normalizePhone(req.query.phone);
    if (!normalized) return res.json({ customer: null });
    const profile = await CustomerProfile.findOne({
      business: req.business._id, phone: { $in: phoneVariants(normalized) },
    });
    if (!profile) return res.json({ customer: null });
    const lastVisit = await Queue.findOne({ customerProfile: profile._id, status: 'completed' })
      .sort({ completedAt: -1 });
    return res.json({
      customer: {
        _id: profile._id, name: profile.name, phone: profile.phone,
        visitCount: profile.visitCount, lastVisitAt: profile.lastVisitAt,
        lastService: lastVisit?.serviceName || '', lastBarber: lastVisit?.staffName || '',
        preferences: profile.preferences || '',
      },
    });
  } catch (err) { next(err); }
};

// POST /business/customers — manual create; duplicate phone 409 + existing.
exports.createCustomer = async (req, res, next) => {
  try {
    const { name, phone, notes, preferences, tags } = req.body || {};
    if (!String(name || '').trim()) return res.status(400).json({ message: 'Customer name is required' });
    const normalized = normalizePhone(phone);
    if (phone && !normalized) return res.status(400).json({ message: 'Enter a valid 10-digit phone number' });
    if (normalized) {
      const existing = await CustomerProfile.findOne({
        business: req.business._id, phone: { $in: phoneVariants(normalized) },
      });
      if (existing) {
        return res.status(409).json({
          message: 'A customer with this phone already exists',
          customer: profileView(existing),
        });
      }
    }
    let profile = await CustomerProfile.create({
      business: req.business._id,
      name: String(name).trim().slice(0, 80),
      phone: normalized || '',
      notes: String(notes || '').slice(0, 2000),
      preferences: String(preferences || '').slice(0, 2000),
      tags: Array.isArray(tags) ? tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20) : [],
    });
    profile = await linkProfileToRegisteredUser(profile).catch(() => profile);
    return res.status(201).json({ customer: profileView(profile) });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'A customer with this phone already exists' });
    return next(err);
  }
};

// GET /business/customers/:id — profile + visit/bill/appointment history.
exports.getCustomer = async (req, res, next) => {
  try {
    const profile = await loadOwnProfile(req, res);
    if (!profile) return;
    await recomputeProfile(profile._id).catch(() => {});
    const fresh = await CustomerProfile.findById(profile._id);
    const [visits, bills, appointments] = await Promise.all([
      Queue.find({ customerProfile: profile._id }).sort({ queueDate: -1, createdAt: -1 }).limit(100),
      Bill.find({ 'customer.profile': profile._id }).sort({ createdAt: -1 }).limit(100),
      Appointment.find({ customerProfile: profile._id }).sort({ date: -1 }).limit(100),
    ]);
    res.json({
      customer: profileView(fresh || profile),
      visits, bills, appointments,
    });
  } catch (err) { next(err); }
};

// PUT /business/customers/:id
exports.updateCustomer = async (req, res, next) => {
  try {
    const profile = await loadOwnProfile(req, res);
    if (!profile) return;
    const { name, phone, notes, preferences, tags } = req.body || {};
    if (name !== undefined) {
      if (!String(name).trim()) return res.status(400).json({ message: 'Customer name is required' });
      profile.name = String(name).trim().slice(0, 80);
    }
    if (phone !== undefined) {
      const normalized = normalizePhone(phone);
      if (phone && !normalized) return res.status(400).json({ message: 'Enter a valid 10-digit phone number' });
      if (normalized && normalized !== profile.phone) {
        const existing = await CustomerProfile.findOne({
          business: req.business._id, phone: { $in: phoneVariants(normalized) },
        });
        if (existing && String(existing._id) !== String(profile._id)) {
          return res.status(409).json({
            message: 'Another customer already has this phone — merge them instead',
            customer: profileView(existing),
          });
        }
      }
      profile.phone = normalized || '';
    }
    if (notes !== undefined) profile.notes = String(notes || '').slice(0, 2000);
    if (preferences !== undefined) profile.preferences = String(preferences || '').slice(0, 2000);
    if (tags !== undefined) {
      profile.tags = Array.isArray(tags) ? tags.map((t) => String(t).trim()).filter(Boolean).slice(0, 20) : [];
    }
    await profile.save();
    const linked = await linkProfileToRegisteredUser(profile).catch(() => profile);
    res.json({ customer: profileView(linked) });
  } catch (err) {
    if (err.code === 11000) return res.status(409).json({ message: 'A customer with this phone already exists' });
    return next(err);
  }
};

// POST /business/customers/:id/merge { sourceId } — merge source into :id.
exports.mergeCustomer = async (req, res, next) => {
  try {
    const profile = await loadOwnProfile(req, res);
    if (!profile) return;
    const merged = await mergeProfiles({
      businessId: req.business._id,
      sourceId: (req.body || {}).sourceId,
      targetId: profile._id,
    });
    res.json({ customer: profileView(merged) });
  } catch (err) { fail(res, err) || next(err); }
};

// POST /business/customers/:id/link-user — link/merge by registered phone.
exports.linkCustomerUser = async (req, res, next) => {
  try {
    const profile = await loadOwnProfile(req, res);
    if (!profile) return;
    const linked = await linkProfileToRegisteredUser(profile);
    res.json({ customer: profileView(linked), linked: Boolean(linked.user) });
  } catch (err) { fail(res, err) || next(err); }
};

// --- Owner review moderation -------------------------------------------------

// GET /business/reviews — all reviews incl. hidden (owner).
exports.listBusinessReviews = async (req, res, next) => {
  try {
    const reviews = await Review.find({ business: req.business._id })
      .populate('user', 'name').sort({ createdAt: -1 }).limit(200);
    res.json({ reviews, rating: req.business.rating || 0, reviewCount: req.business.reviewCount || 0 });
  } catch (err) { next(err); }
};

async function loadOwnReview(req, res) {
  const review = await Review.findById(req.params.id);
  if (!review) { res.status(404).json({ message: 'Review not found' }); return null; }
  if (String(review.business) !== String(req.business._id)) {
    res.status(403).json({ message: 'Not authorized for this review' });
    return null;
  }
  return review;
}

// PUT /business/reviews/:id/reply { text }
exports.replyReview = async (req, res, next) => {
  try {
    const review = await loadOwnReview(req, res);
    if (!review) return;
    const text = String((req.body || {}).text || '').trim().slice(0, 1000);
    review.reply = { text, at: text ? new Date() : null, by: req.user._id };
    await review.save();
    res.json({ review });
  } catch (err) { next(err); }
};

// PUT /business/reviews/:id/hide { isHidden }
exports.hideReview = async (req, res, next) => {
  try {
    const review = await loadOwnReview(req, res);
    if (!review) return;
    review.isHidden = Boolean((req.body || {}).isHidden);
    await review.save();
    const { rating, reviewCount } = await refreshBusinessRating(req.business._id);
    res.json({ review, rating, reviewCount });
  } catch (err) { next(err); }
};

// --- Customer review submission ----------------------------------------------

// POST /customer/reviews { queueId?, appointmentId?, rating, comment }
exports.createReview = async (req, res, next) => {
  try {
    if (req.user.role !== 'customer') {
      return res.status(403).json({ message: 'Only customers can review a visit' });
    }
    const { queueId, appointmentId, rating, comment } = req.body || {};
    const review = await submitReview({ user: req.user, queueId, appointmentId, rating, comment });
    return res.status(201).json({ review });
  } catch (err) { return fail(res, err) || next(err); }
};

// GET /customer/reviews/reviewable — completed visits not yet reviewed + mine.
exports.reviewableVisits = async (req, res, next) => {
  try {
    const [queues, appointments, mine] = await Promise.all([
      Queue.find({ user: req.user._id, status: 'completed' })
        .populate('business', 'name').sort({ completedAt: -1 }).limit(50),
      Appointment.find({ user: req.user._id, status: 'completed' })
        .populate('business', 'name').sort({ date: -1 }).limit(50),
      Review.find({ user: req.user._id }).sort({ createdAt: -1 }).limit(50),
    ]);
    const reviewedKeys = new Set(mine.map((r) => r.visitKey).filter(Boolean));
    const queueAppointmentIds = new Set(queues.map((q) => q.appointment && String(q.appointment._id || q.appointment)).filter(Boolean));
    const visits = [
      ...queues.map((q) => ({
        queueId: q._id, appointmentId: q.appointment || null,
        businessName: q.business?.name || '', serviceName: q.serviceName || '',
        barberName: q.staffName || '', completedAt: q.completedAt || q.queueDate,
        reviewed: reviewedKeys.has(`queue:${q._id}`),
      })),
      ...appointments
        .filter((a) => !queueAppointmentIds.has(String(a._id)))
        .map((a) => ({
          queueId: null, appointmentId: a._id,
          businessName: a.business?.name || '', serviceName: a.serviceName || a.service || '',
          barberName: a.staffName || '', completedAt: a.date,
          reviewed: reviewedKeys.has(`appointment:${a._id}`),
        })),
    ].sort((a, b) => new Date(b.completedAt) - new Date(a.completedAt));
    res.json({ visits, reviews: mine });
  } catch (err) { next(err); }
};
