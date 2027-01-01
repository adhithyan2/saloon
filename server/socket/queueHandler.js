const jwt = require('jsonwebtoken');
const { computeQueueState } = require('../services/etaService');
const { loadGuestTracking, buildTrackingById } = require('../services/trackingService');
const Business = require('../models/Business');
const Queue = require('../models/Queue');
const User = require('../models/User');

let ioInstance = null;

/**
 * Socket authorization (guest-booking product):
 * - Owner JWT: user:<id>, business:<id> (own salon) and queue:<id>
 *   rooms with full payloads. Legacy customer/staff tokens get nothing.
 * - Guest tracking: a guest joins guest-queue:<queueId> only after
 *   proving the booking phone (handshake auth {queueId, phone} or a
 *   'join-guest-tracking' emit). That room receives ONLY the redacted
 *   tracking payload (own token/status/ahead/ETA/isNext/isCalled +
 *   salon aggregates) as 'guest-tracking' events — the moment
 *   aheadCount hits 1 (isNext) or the token is called, the guest's
 *   page can notify them. Polling GET /api/guest/track is the fallback.
 * - public:<id> room: anyone, redacted summary only.
 * - Broadcasts originate from authenticated REST mutations only.
 */
const setupSocket = (io) => {
  ioInstance = io;

  io.on('connection', async (socket) => {
    socket.data.user = null;
    socket.data.guestQueueId = null;
    try {
      const token = socket.handshake.auth?.token;
      if (token) {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (decoded?.id) {
          const user = await User.findById(decoded.id).select('role isActive');
          if (user && user.isActive && user.role === 'owner') {
            socket.data.user = { id: String(user._id), role: user.role };
            socket.join(`user:${user._id}`);
          }
        }
      }
    } catch (err) {
      // Invalid token: connection may still use public/guest rooms.
    }

    async function joinGuestTracking(queueId, phone) {
      if (!queueId || !phone) return false;
      const tracking = await loadGuestTracking(queueId, phone).catch(() => null);
      if (!tracking) return false;
      socket.data.guestQueueId = String(queueId);
      socket.join(`guest-queue:${queueId}`);
      socket.emit('guest-tracking', tracking);
      return true;
    }

    // Guests may present queueId+phone in the handshake auth.
    const { queueId: authQueueId, phone: authPhone } = socket.handshake.auth || {};
    if (authQueueId && authPhone) {
      await joinGuestTracking(authQueueId, authPhone);
    }

    socket.on('join-guest-tracking', async (payload) => {
      const queueId = payload?.queueId || payload?.id;
      await joinGuestTracking(queueId, payload?.phone);
    });

    socket.on('join-business-room', async (businessId) => {
      const user = socket.data.user;
      if (!businessId || !user) return;
      const business = await Business.findById(businessId).select('owner').catch(() => null);
      if (business && String(business.owner) === user.id) {
        socket.join(`business:${businessId}`);
      }
    });

    socket.on('join-public-room', (businessId) => {
      if (businessId) socket.join(`public:${businessId}`);
    });

    socket.on('join-queue-room', async (payload) => {
      // Owner: plain queueId. Guest: { queueId, phone } — routed to the
      // redacted guest room, never the owner's full-payload room.
      if (payload && typeof payload === 'object') {
        await joinGuestTracking(payload.queueId || payload.id, payload.phone);
        return;
      }
      const queueId = payload;
      const user = socket.data.user;
      if (!queueId || !user) return;
      const queue = await Queue.findById(queueId).select('business').catch(() => null);
      if (!queue) return;
      const business = await Business.findById(queue.business).select('owner').catch(() => null);
      if (business && String(business.owner) === user.id) {
        socket.join(`queue:${queueId}`);
      }
    });
  });
};

function redactedPublicState(state) {
  return {
    businessId: state.businessId,
    salonName: state.salonName || '',
    isOpen: state.isOpen,
    activeStaff: state.activeStaff,
    waiting: state.waiting,
    beingServed: state.beingServed,
    currentToken: state.currentToken,
    currentTokenLabel: state.currentTokenLabel || null,
    computedAt: state.computedAt,
  };
}

// Redacted per-guest payload derived from a live queue-state entry.
// Never carries names or phone numbers of anyone.
function guestTrackingPayload(entry, state) {
  const aheadCount = entry.status === 'waiting' ? (entry.peopleAhead ?? 0) : 0;
  return {
    queueId: entry.queueId,
    id: entry.queueId,
    tokenNumber: entry.tokenNumber,
    tokenLabel: entry.tokenLabel,
    status: entry.status,
    aheadCount,
    peopleAhead: aheadCount,
    etaMinutes: entry.etaMinutes ?? 0,
    estimatedWaitTime: entry.etaMinutes ?? 0,
    isNext: entry.status === 'waiting' && aheadCount === 1,
    isCalled: entry.status === 'called',
    isInService: entry.status === 'in_service',
    salonName: state.salonName || '',
    businessName: state.salonName || '',
    serviceName: entry.serviceName || entry.service || '',
    // Guest's own chosen style (not PII), mirroring REST tracking.
    style: entry.style || (entry.styleId
      ? { id: entry.styleId, name: entry.styleName || '', image: entry.styleImage || '' }
      : null),
    styleId: entry.styleId || null,
    styleName: entry.styleName || '',
    styleImage: entry.styleImage || '',
    staffId: entry.staffId || null,
    staffName: entry.staffName || '',
    barberName: entry.staffName || '',
    nowServingTokenLabel: state.currentTokenLabel || null,
    nowServing: state.currentTokenLabel || null,
    currentTokenLabel: state.currentTokenLabel || null,
    waitingCount: state.waiting,
    timeSlot: entry.timeSlot || null,
    queuePaused: Boolean(state.queuePaused),
    updatedAt: state.computedAt || new Date().toISOString(),
  };
}

/**
 * Recompute the live queue state for a business and push it:
 *  - business room (owner-authenticated): full queue + state
 *  - public room: redacted summary only
 *  - queue/user rooms: owner's per-entry payload
 *  - guest-queue rooms: that guest's redacted tracking payload,
 *    including a final update when their entry leaves the live queue
 *    (completed/skipped/no-show/cancelled) or belongs to a future date.
 */
async function broadcastQueueRefresh(businessId) {
  if (!ioInstance || !businessId) return;
  try {
    const state = await computeQueueState(businessId);

    ioInstance.to(`business:${businessId}`).emit('queue-refresh', state.queue || []);
    ioInstance.to(`business:${businessId}`).emit('queue-state', state);
    ioInstance.to(`public:${businessId}`).emit('queue-state', redactedPublicState(state));
    ioInstance.to(`business:${businessId}`).emit('appointments-refresh', {
      refresh: true,
      timestamp: new Date(),
    });

    const liveIds = new Set();
    for (const entry of state.queue || []) {
      const payload = { ...entry, businessId };
      if (entry.queueId) {
        liveIds.add(String(entry.queueId));
        ioInstance.to(`queue:${entry.queueId}`).emit('position-update', payload);
        ioInstance.to(`guest-queue:${entry.queueId}`).emit(
          'guest-tracking', guestTrackingPayload(entry, state)
        );
      }
      if (entry.userId) ioInstance.to(`user:${entry.userId}`).emit('position-update', payload);
    }

    // Guests whose entry is no longer in today's live list (finished,
    // or a future-date booking) still get their own tracking update.
    // The room was phone-verified at join, so no phone is needed here.
    const rooms = ioInstance.sockets?.adapter?.rooms;
    if (rooms) {
      const staleIds = [...rooms.keys()]
        .filter((room) => room.startsWith('guest-queue:'))
        .map((room) => room.slice('guest-queue:'.length))
        .filter((id) => !liveIds.has(id));
      await Promise.all(staleIds.map(async (id) => {
        const tracking = await buildTrackingById(id).catch(() => null);
        if (tracking) ioInstance.to(`guest-queue:${id}`).emit('guest-tracking', tracking);
      }));
    }
  } catch (err) {
    console.error('broadcastQueueRefresh error:', err.message);
  }
}

function emitToUser(userId, event, payload) {
  if (!ioInstance || !userId) return;
  ioInstance.to(`user:${userId}`).emit(event, payload);
}

function emitToBusiness(businessId, event, payload) {
  if (!ioInstance || !businessId) return;
  ioInstance.to(`business:${businessId}`).emit(event, payload);
}

module.exports = setupSocket;
module.exports.emitToUser = emitToUser;
module.exports.emitToBusiness = emitToBusiness;
module.exports.broadcastQueueRefresh = broadcastQueueRefresh;
module.exports.redactedPublicState = redactedPublicState;
module.exports.guestTrackingPayload = guestTrackingPayload;
