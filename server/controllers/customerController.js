const Queue = require('../models/Queue');
const Review = require('../models/Review');
const { getTodayRange } = require('../utils/helpers');
const { getSlotGrid } = require('../services/availabilityService');
const { getSalon, sendSetupRequired } = require('../services/salonService');
const { HAIRCUT_STYLES, STYLE_CATEGORIES, enrichStyle } = require('../config/haircutStyles');
const { recommendStyles, normalizeAnswers } = require('../services/styleFinderService');

/**
 * Public salon endpoints (no account): profile + live queue summary,
 * reviews, and the slot grid guests book from. Guest booking/tracking
 * lives in guestController; there is no customer dashboard/profile.
 */
// Public salon view: never expose barber phone numbers, UPI ID/QR, owner,
// or internal queue/appointment settings. UPI details are served only by
// the authenticated payment endpoint.
function publicSalonView(salon) {
  const b = salon?.toObject ? salon.toObject() : { ...(salon || {}) };
  delete b.owner;
  delete b.queueSettings;
  delete b.appointmentSettings;
  if (Array.isArray(b.staff)) {
    b.staff = b.staff.map((member) => {
      const { phone, ...rest } = member;
      return rest;
    });
  }
  if (b.payments) {
    b.payments = {
      requirePayment: Boolean(b.payments.requirePayment),
      advanceAmount: b.payments.advanceAmount || 0,
      advanceType: b.payments.advanceType || 'fixed',
      paymentMode: b.payments.paymentMode || 'both',
    };
  }
  return b;
}

/** GET /api/salon — the one salon's public profile + live queue + reviews. */
exports.getSalonPublic = async (req, res, next) => {
  try {
    const salon = await getSalon();
    if (!salon) return sendSetupRequired(res);

    const { start, end } = getTodayRange();
    const waiting = await Queue.countDocuments({
      business: salon._id,
      queueDate: { $gte: start, $lte: end },
      status: 'waiting',
    });
    const called = await Queue.countDocuments({
      business: salon._id,
      queueDate: { $gte: start, $lte: end },
      status: 'called',
    });
    const currentToken = await Queue.findOne({
      business: salon._id,
      queueDate: { $gte: start, $lte: end },
      status: 'called',
    }).sort({ calledAt: -1 });
    const reviews = await Review.find({ business: salon._id, isHidden: { $ne: true } })
      .populate('user', 'name')
      .sort({ createdAt: -1 })
      .limit(5);

    res.json({
      salon: publicSalonView(salon),
      liveQueue: {
        waiting,
        beingServed: called,
        currentToken: currentToken?.tokenNumber || null,
        estimatedWait: waiting * (salon.avgServiceTime || 5),
      },
      recentReviews: reviews.map(reviewView),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * GET /api/salon/styles — haircut-styles catalogue for the gallery.
 * Each style is enriched with its matched salon service + price where
 * mappable (serviceHint vs service names). Unlike the other salon
 * endpoints this never 503s: before setup (or if the salon lookup
 * fails) the catalogue is returned with service/price null so the
 * gallery still renders.
 */
exports.getStyles = async (req, res, next) => {
  try {
    let salon = null;
    try {
      salon = await getSalon('name services');
    } catch { salon = null; }
    const services = salon?.services || [];
    res.json({
      styles: HAIRCUT_STYLES.map((style) => enrichStyle(style, services)),
      categories: [...STYLE_CATEGORIES],
      salonSeeded: Boolean(salon),
    });
  } catch (error) {
    next(error);
  }
};

/**
 * POST /api/salon/styles/recommend — style finder recommendations.
 * Body: { answers: { faceShape, hairType, length, maintenance, beard,
 * vibe } } (or the answers flat). Scoring is a transparent tag match
 * over the catalogue (services/styleFinderService) — the guest's photo
 * is never analysed or required here. Never 503s, like getStyles.
 */
exports.recommendStyles = async (req, res, next) => {
  try {
    let salon = null;
    try {
      salon = await getSalon('name services');
    } catch { salon = null; }
    const answers = normalizeAnswers(req.body?.answers || req.body || {});
    res.json({
      answers,
      recommendations: recommendStyles(answers, salon?.services || []),
      method: 'guided-questions',
    });
  } catch (error) {
    next(error);
  }
};

/** GET /api/salon/reviews — visible reviews for the salon. */
exports.getSalonReviews = async (req, res, next) => {
  try {
    const salon = await getSalon();
    if (!salon) return sendSetupRequired(res);
    const reviews = await Review.find({ business: salon._id, isHidden: { $ne: true } })
      .populate('user', 'name')
      .sort({ createdAt: -1 });
    res.json({ reviews: reviews.map(reviewView) });
  } catch (error) {
    next(error);
  }
};

/** GET /api/salon/slots?date=&serviceId=&staffId= — no business selection. */
exports.getSlots = async (req, res, next) => {
  try {
    const { date, service, serviceId, staff, staffId } = req.query;
    if (!date) {
      return res.status(400).json({ message: 'date query parameter is required' });
    }

    const salon = await getSalon('name timeSlots services staff avgServiceTime openingHours isActive businessStatus');
    if (!salon) return sendSetupRequired(res);

    const serviceDoc = (salon.services || []).find(
      (sv) => (serviceId && String(sv._id) === String(serviceId)) || sv.name === service
    ) || null;
    const interval = salon.timeSlots?.interval || 30;

    const requestedStaff = staffId || staff;
    let staffDoc = null;
    if (requestedStaff && requestedStaff !== 'any') {
      staffDoc = (salon.staff || []).find((m) => String(m._id) === String(requestedStaff)) || null;
      if (!staffDoc) {
        return res.status(400).json({ message: 'Selected barber not found' });
      }
    }

    const slots = await getSlotGrid(salon, date, staffDoc, {
      serviceId: serviceDoc?._id,
      serviceDuration: serviceDoc?.duration || interval,
    });

    res.json({ slots, service: service || null, date, interval });
  } catch (error) {
    next(error);
  }
};

function reviewView(review) {
  const plain = typeof review.toObject === 'function' ? review.toObject() : { ...review };
  const displayName = plain.customerName || plain.user?.name || 'Customer';
  return { ...plain, customerName: displayName, displayName };
}

exports.__test = { publicSalonView, reviewView };
