const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const Business = require('../models/Business');
const Notification = require('../models/Notification');
const Review = require('../models/Review');
const User = require('../models/User');
const { getTodayRange, escapeRegExp, nowMinutesIST, dateKeyOf, dayRangeForDateKey, weekdayNameForDateKey, istDateKey, getNextAvailableSlot } = require('../utils/helpers');
const { tokenLabel } = require('../services/queueService');
const { getCrowdAnalytics, buildBestTimes, getExpectedQueue } = require('../services/crowdAnalyticsService');
const { buildRecommendations } = require('../services/recommendationService');
const { getSlotGrid } = require('../services/availabilityService');

// Phase 0 public view: never expose staff phone numbers, UPI ID/QR, owner,
// or internal queue/appointment settings to unauthenticated or other users.
// UPI details are served only by the authenticated payment endpoint.
function publicBusinessView(business) {
  const b = business?.toObject ? business.toObject() : { ...(business || {}) };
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

function haversineDistance(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const dLat = ((lat2 - lat1) * Math.PI) / 180;
  const dLng = ((lng2 - lng1) * Math.PI) / 180;
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function estimateTravelTime(distanceKm) {
  const avgSpeedKmh = 30;
  return Math.max(1, Math.ceil((distanceKm / avgSpeedKmh) * 60));
}

function timeToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const [h, m] = timeStr.split(':').map(Number);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

exports.updateProfile = async (req, res, next) => {
  try {
    const { name, phone, location, vibrationPreference } = req.body;
    const updates = { name, phone, location };
    if (typeof vibrationPreference === 'boolean') {
      updates.vibrationPreference = vibrationPreference;
    }
    if (phone && phone !== req.user.phone) {
      updates.phoneVerified = false;
      updates.phoneOtp = '';
      updates.phoneOtpExpires = null;
    }
    const user = await User.findByIdAndUpdate(
      req.user._id,
      updates,
      { new: true, runValidators: true }
    );
    if (!user) return res.status(404).json({ message: 'User not found' });
    res.json({ user });
  } catch (error) {
    next(error);
  }
};

exports.getDashboard = async (req, res, next) => {
  try {
    const { start, end } = getTodayRange();

    const upcomingAppointment = await Appointment.findOne({
      user: req.user._id,
      status: { $in: ['pending', 'confirmed', 'checked_in'] },
      date: { $gte: start },
    }).populate('business', 'name category address phone').sort({ date: 1 });

    const activeQueue = await Queue.findOne({
      user: req.user._id,
      queueDate: { $gte: start, $lte: end },
      status: { $in: ['waiting', 'called', 'in_service'] },
    }).populate('business', 'name category').sort({ tokenNumber: 1 });

    let queueStatus = null;
    if (activeQueue) {
      const peopleAhead = await Queue.countDocuments({
        business: activeQueue.business._id,
        queueDate: { $gte: start, $lte: end },
        tokenNumber: { $lt: activeQueue.tokenNumber },
        status: { $in: ['waiting', 'called', 'in_service'] },
      });
      const currentToken = await Queue.findOne({
        business: activeQueue.business._id,
        queueDate: { $gte: start, $lte: end },
        status: 'called',
      }).sort({ calledAt: -1 });
      queueStatus = {
        peopleAhead,
        currentToken: currentToken?.tokenNumber || null,
        estimatedWaitTime: peopleAhead * 5,
      };
    }

    const recentAppointments = await Appointment.find({ user: req.user._id })
      .populate('business', 'name category')
      .sort({ date: -1 })
      .limit(5);

    const unreadNotifications = await Notification.find({ user: req.user._id, read: false })
      .sort({ createdAt: -1 })
      .limit(10);

    const unreadCount = await Notification.countDocuments({ user: req.user._id, read: false });

    const nearbyBusinesses = (await Business.find({ isActive: true, approvalStatus: 'approved' })
      .limit(6)
      .sort({ rating: -1 })).map(publicBusinessView);

    res.json({
      upcomingAppointment,
      activeQueue,
      queueStatus,
      recentAppointments,
      unreadNotifications,
      unreadCount,
      nearbyBusinesses,
    });
  } catch (error) {
    next(error);
  }
};

exports.getNearbyBusinesses = async (req, res, next) => {
  try {
    const { category, search, lat, lng, radius } = req.query;
    const filter = { isActive: true, approvalStatus: 'approved' };
    if (category) filter.category = category;
    if (search) {
      const escaped = escapeRegExp(search);
      filter.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { category: { $regex: escaped, $options: 'i' } },
        { 'services.name': { $regex: escaped, $options: 'i' } },
        { description: { $regex: escaped, $options: 'i' } },
      ];
    }

    let businesses;
    if (lat && lng) {
      const pipeline = [
        {
          $geoNear: {
            near: { type: 'Point', coordinates: [parseFloat(lng), parseFloat(lat)] },
            distanceField: 'distance',
            maxDistance: (parseFloat(radius) || 10) * 1000,
            spherical: true,
            query: filter,
          },
        },
        { $limit: 20 },
      ];
      businesses = await Business.aggregate(pipeline);
    } else {
      businesses = await Business.find(filter).sort({ rating: -1 }).limit(20);
    }

    res.json({ businesses: businesses.map(publicBusinessView) });
  } catch (error) {
    next(error);
  }
};

exports.getExploreBusinesses = async (req, res, next) => {
  try {
    const { category, search, lat, lng, radius } = req.query;
    const filter = { isActive: true, approvalStatus: 'approved' };
    if (category && category !== 'all') filter.category = category;
    if (search) {
      const escaped = escapeRegExp(search);
      filter.$or = [
        { name: { $regex: escaped, $options: 'i' } },
        { category: { $regex: escaped, $options: 'i' } },
        { 'services.name': { $regex: escaped, $options: 'i' } },
        { description: { $regex: escaped, $options: 'i' } },
      ];
    }

    let businesses;
    if (lat && lng) {
      const pipeline = [
        {
          $geoNear: {
            near: { type: 'Point', coordinates: [parseFloat(lng), parseFloat(lat)] },
            distanceField: 'distance',
            maxDistance: (parseFloat(radius) || 20) * 1000,
            spherical: true,
            query: filter,
          },
        },
        { $limit: 30 },
      ];
      businesses = await Business.aggregate(pipeline);
    } else {
      businesses = await Business.find(filter).sort({ rating: -1 }).limit(30);
    }

    const { start, end } = getTodayRange();
    const nowMin = nowMinutesIST();

    const enriched = await Promise.all(businesses.map(async (raw) => {
      const b = raw.toObject ? raw.toObject() : raw;
      const waiting = await Queue.countDocuments({
        business: b._id,
        queueDate: { $gte: start, $lte: end },
        status: 'waiting',
      });
      const called = await Queue.countDocuments({
        business: b._id,
        queueDate: { $gte: start, $lte: end },
        status: 'called',
      });
      const currentToken = await Queue.findOne({
        business: b._id,
        queueDate: { $gte: start, $lte: end },
        status: 'called',
      }).sort({ calledAt: -1 });

      const reviewAgg = await Review.aggregate([
        { $match: { business: b._id, isHidden: { $ne: true } } },
        { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
      ]);
      const averageRating = reviewAgg[0] ? Math.round(reviewAgg[0].avg * 10) / 10 : b.rating || 0;
      const reviewCount = reviewAgg[0]?.count || 0;

      const busLat = b.location?.coordinates?.[1];
      const busLng = b.location?.coordinates?.[0];
      let distanceKm = null;
      if (lat && lng && busLat !== undefined && busLng !== undefined && (busLat !== 0 || busLng !== 0)) {
        distanceKm = haversineDistance(parseFloat(lat), parseFloat(lng), busLat, busLng);
      } else if (b.distance) {
        distanceKm = b.distance / 1000;
      }
      const travelTimeMin = distanceKm !== null ? estimateTravelTime(distanceKm) : null;

      const openMin = timeToMinutes(b.timeSlots?.open);
      const closeMin = timeToMinutes(b.timeSlots?.close);
      const isOpen = openMin !== null && closeMin !== null && nowMin >= openMin && nowMin < closeMin;

      let availableSlots = 0;
      if (openMin !== null && closeMin !== null) {
        const interval = b.timeSlots?.interval || 30;
        const totalSlots = Math.max(0, Math.floor((closeMin - openMin) / interval));
        const booked = await Appointment.countDocuments({
          business: b._id,
          date: { $gte: start, $lte: end },
      status: { $in: ['pending', 'confirmed', 'check_in_requested', 'checked_in'] },
        });
        availableSlots = Math.max(0, totalSlots - booked);
      }

      return {
        _id: b._id,
        name: b.name,
        category: b.category,
        address: b.address,
        phone: b.phone,
        rating: b.rating,
        averageRating,
        reviewCount,
        distanceKm: distanceKm !== null ? Math.round(distanceKm * 100) / 100 : null,
        travelTimeMin,
        isOpen,
        openTime: b.timeSlots?.open || null,
        closeTime: b.timeSlots?.close || null,
        availableSlots,
        location: b.location,
        liveQueue: {
          waiting,
          beingServed: called,
          currentToken: currentToken?.tokenNumber || null,
          estimatedWaitTime: waiting * (b.avgServiceTime || 5),
        },
      };
    }));

    const candidates = enriched.filter((b) => b.isOpen);
    const pool = candidates.length > 0 ? candidates : enriched;

    let recommendation = null;
    if (pool.length > 0) {
      const maxWait = Math.max(1, ...pool.map((b) => b.liveQueue.waiting));
      const maxTravel = Math.max(1, ...pool.map((b) => b.travelTimeMin || 30));
      const maxDistance = Math.max(0.001, ...pool.map((b) => b.distanceKm || 0.001));
      const maxSlots = Math.max(1, ...pool.map((b) => b.availableSlots));

      const scored = pool.map((b) => {
        const waitScore = b.liveQueue.waiting / maxWait;
        const travelScore = (b.travelTimeMin || 30) / maxTravel;
        const distanceScore = (b.distanceKm || 0.001) / maxDistance;
        const ratingScore = (5 - b.averageRating) / 5;
        const slotsScore = 1 - b.availableSlots / maxSlots;
        const score = waitScore * 0.3 + travelScore * 0.3 + distanceScore * 0.15 + ratingScore * 0.1 + slotsScore * 0.15;
        return { business: b, score };
      });

      scored.sort((a, b2) => a.score - b2.score);
      const best = scored[0].business;
      const leaveInMinutes = best.travelTimeMin !== null
        ? Math.max(0, best.liveQueue.estimatedWaitTime - best.travelTimeMin)
        : null;

      recommendation = {
        business: best,
        message: `${best.name} — ${best.liveQueue.estimatedWaitTime} min waiting`,
        leaveInMinutes,
        leaveMessage: leaveInMinutes !== null
          ? `Leave in approximately ${leaveInMinutes} minutes to arrive on time.`
          : 'Leave now to arrive on time.',
        reason: 'Optimized for queue size, wait time, distance and availability',
      };
    }

    res.json({ businesses: enriched, recommendation, userLocation: lat && lng ? { lat: parseFloat(lat), lng: parseFloat(lng) } : null });
  } catch (error) {
    next(error);
  }
};

exports.getBusinessReviews = async (req, res, next) => {
  try {
    const reviews = await Review.find({ business: req.params.businessId, isHidden: { $ne: true } })
      .populate('user', 'name')
      .sort({ createdAt: -1 });
    res.json({ reviews });
  } catch (error) {
    next(error);
  }
};

exports.getBusinessPublic = async (req, res, next) => {
  try {
    const business = await Business.findOne({
      _id: req.params.businessId,
      isActive: true,
      approvalStatus: 'approved',
    });

    if (!business) {
      return res.status(404).json({ message: 'Business not found' });
    }

    const { start, end } = getTodayRange();
    const waiting = await Queue.countDocuments({
      business: business._id,
      queueDate: { $gte: start, $lte: end },
      status: 'waiting',
    });
    const called = await Queue.countDocuments({
      business: business._id,
      queueDate: { $gte: start, $lte: end },
      status: 'called',
    });

    const currentToken = await Queue.findOne({
      business: business._id,
      queueDate: { $gte: start, $lte: end },
      status: 'called',
    }).sort({ calledAt: -1 });

    const reviews = await Review.find({ business: business._id, isHidden: { $ne: true } })
      .populate('user', 'name')
      .sort({ createdAt: -1 })
      .limit(5);

    res.json({
      business: publicBusinessView(business),
      liveQueue: {
        waiting,
        beingServed: called,
        currentToken: currentToken?.tokenNumber || null,
        estimatedWait: waiting * (business.avgServiceTime || 5),
      },
      recentReviews: reviews,
    });
  } catch (error) {
    next(error);
  }
};

exports.verifyQueueToken = async (req, res, next) => {
  try {
    const queue = await Queue.findById(req.params.queueId)
      .populate('business', 'name settings queueSettings avgServiceTime')
      .populate('user', 'name');

    if (!queue) {
      return res.status(404).json({ message: 'Token not found' });
    }

    const { start, end } = getTodayRange();
    const peopleAhead = await Queue.countDocuments({
      business: queue.business._id,
      queueDate: { $gte: start, $lte: end },
      tokenNumber: { $lt: queue.tokenNumber },
      status: { $in: ['waiting', 'called', 'in_service'] },
    });

    res.json({
      queue: {
        _id: queue._id,
        tokenNumber: queue.tokenNumber,
        tokenLabel: tokenLabel(queue.business, queue.tokenNumber),
        status: queue.status,
        walkInName: queue.walkInName,
        customerName: queue.user?.name,
        businessName: queue.business?.name,
        position: peopleAhead + 1,
        estimatedWaitTime: peopleAhead * (queue.business?.avgServiceTime || 5),
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.getSlots = async (req, res, next) => {
  try {
    // Phase 2: slots reflect the chosen barber's schedule/breaks/holidays
    // and per-barber conflicts; no barber = available if any qualified
    // barber is free. Response shape unchanged: { slots: [{time, available}] }.
    const { business, date, service, serviceId, staff, staffId } = req.query;
    if (!business) {
      return res.status(400).json({ message: 'business query parameter is required' });
    }
    if (!date) {
      return res.status(400).json({ message: 'date query parameter is required' });
    }

    const businessDoc = await Business.findById(business)
      .select('name timeSlots services staff avgServiceTime openingHours isActive approvalStatus businessStatus');
    if (!businessDoc) {
      return res.status(404).json({ message: 'Business not found' });
    }

    const serviceDoc = (businessDoc.services || []).find(
      (sv) => (serviceId && String(sv._id) === String(serviceId)) || sv.name === service
    ) || null;
    const interval = businessDoc.timeSlots?.interval || 30;

    const requestedStaff = staffId || staff;
    let staffDoc = null;
    if (requestedStaff && requestedStaff !== 'any') {
      staffDoc = (businessDoc.staff || []).find((m) => String(m._id) === String(requestedStaff)) || null;
      if (!staffDoc) {
        return res.status(400).json({ message: 'Selected barber not found' });
      }
    }

    const slots = await getSlotGrid(businessDoc, date, staffDoc, {
      serviceId: serviceDoc?._id,
      serviceDuration: serviceDoc?.duration || interval,
    });

    res.json({ slots, service: service || null, date, interval });
  } catch (error) {
    next(error);
  }
};

// ---------------------------------------------------------------------------
// Phase 0: crowd / best-times / expected-queue / compare endpoints. The web
// UI already called these through aliased/missing client methods; the
// underlying services existed but were unreachable.
// ---------------------------------------------------------------------------

async function loadPublicBusiness(req, res) {
  const business = await Business.findOne({
    _id: req.params.businessId,
    isActive: true,
    approvalStatus: 'approved',
  });
  if (!business) {
    res.status(404).json({ message: 'Business not found' });
    return null;
  }
  return business;
}

exports.getCrowdAnalytics = async (req, res, next) => {
  try {
    const business = await loadPublicBusiness(req, res);
    if (!business) return;
    res.json(await getCrowdAnalytics(business));
  } catch (error) { next(error); }
};

exports.getBestTimes = async (req, res, next) => {
  try {
    const business = await loadPublicBusiness(req, res);
    if (!business) return;
    res.json(await buildBestTimes(business));
  } catch (error) { next(error); }
};

exports.getExpectedQueue = async (req, res, next) => {
  try {
    const business = await loadPublicBusiness(req, res);
    if (!business) return;
    const { date, time, serviceId, staff, staffId } = req.query;
    res.json(await getExpectedQueue(business, {
      date,
      time,
      serviceId,
      staffId: staffId || staff,
    }));
  } catch (error) { next(error); }
};

exports.compareServices = async (req, res, next) => {
  try {
    const { service, lat, lng } = req.query;
    if (!service || !String(service).trim()) {
      return res.status(400).json({ message: 'service query parameter is required' });
    }
    const escaped = escapeRegExp(String(service).trim());
    const businesses = await Business.find({
      isActive: true,
      approvalStatus: 'approved',
      services: {
        $elemMatch: {
          name: { $regex: escaped, $options: 'i' },
          isAvailable: { $ne: false },
        },
      },
    }).limit(20);

    const { start, end } = getTodayRange();
    const nowMin = nowMinutesIST();
    const userLat = parseFloat(lat);
    const userLng = parseFloat(lng);
    const hasLocation = !Number.isNaN(userLat) && !Number.isNaN(userLng);

    const results = await Promise.all(businesses.map(async (business) => {
      const matched = (business.services || []).find(
        (sv) => sv.isAvailable !== false && new RegExp(escaped, 'i').test(sv.name)
      );
      const waiting = await Queue.countDocuments({
        business: business._id,
        queueDate: { $gte: start, $lte: end },
        status: 'waiting',
      });
      const reviewAgg = await Review.aggregate([
        { $match: { business: business._id, isHidden: { $ne: true } } },
        { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
      ]);
      const booked = await Appointment.find({
        business: business._id,
        date: { $gte: start, $lte: end },
        status: { $in: ['pending', 'confirmed', 'check_in_requested', 'checked_in'] },
      }).select('timeSlot');
      const open = business.timeSlots?.open || '09:00';
      const close = business.timeSlots?.close || '18:00';
      const interval = business.timeSlots?.interval || 30;
      const nextAvailableSlot = getNextAvailableSlot(
        open, close, interval, nowMin, booked.map((a) => a.timeSlot)
      );
      const openMin = timeToMinutes(open);
      const closeMin = timeToMinutes(close);
      const isOpen = openMin !== null && closeMin !== null && nowMin >= openMin && nowMin < closeMin;

      let distanceKm = null;
      const busLat = business.location?.coordinates?.[1];
      const busLng = business.location?.coordinates?.[0];
      if (hasLocation && busLat !== undefined && busLng !== undefined && (busLat !== 0 || busLng !== 0)) {
        distanceKm = Math.round(haversineDistance(userLat, userLng, busLat, busLng) * 100) / 100;
      }

      return {
        businessId: business._id,
        name: business.name,
        category: business.category,
        serviceName: matched?.name || String(service),
        price: matched ? Number(matched.price) || 0 : null,
        queueSize: waiting,
        estimatedWaitTime: waiting * (business.avgServiceTime || 5),
        distanceKm,
        travelTimeMin: distanceKm !== null ? estimateTravelTime(distanceKm) : null,
        rating: reviewAgg[0] ? Math.round(reviewAgg[0].avg * 10) / 10 : business.rating || 0,
        reviewCount: reviewAgg[0]?.count || 0,
        isOpen,
        openTime: open,
        closeTime: close,
        nextAvailableSlot,
        availableSlots: nextAvailableSlot ? 1 : 0,
      };
    }));

    let recommendation = null;
    try {
      recommendation = buildRecommendations(results);
    } catch (err) {
      recommendation = null;
    }
    const reasonsById = new Map(
      (recommendation?.results || []).map((r) => [String(r.businessId), r.reasons || []])
    );
    for (const result of results) {
      result.reasons = reasonsById.get(String(result.businessId)) || [];
    }

    res.json({ results, recommendation });
  } catch (error) { next(error); }
};
