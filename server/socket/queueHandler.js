const jwt = require('jsonwebtoken');
const { computeQueueState } = require('../services/etaService');
const Business = require('../models/Business');
const Queue = require('../models/Queue');
const User = require('../models/User');

let ioInstance = null;

/**
 * Phase 0 socket authorization:
 * - A valid JWT identifies the user; inactive users are rejected.
 * - business:<id> room: only that business's owner (or admin).
 * - queue:<id> room: only the queue entry's customer or the owning business.
 * - public:<id> room: anyone, but receives only a redacted summary
 *   (counts/current token, never customer names or per-customer payloads).
 * - Client-emitted queue-update/call-next/new-booking spam events are gone;
 *   broadcasts originate from authenticated REST mutations only.
 */
const setupSocket = (io) => {
  ioInstance = io;

  io.on('connection', async (socket) => {
    socket.data.user = null;
    try {
      const token = socket.handshake.auth?.token;
      if (token) {
        const decoded = jwt.verify(token, process.env.JWT_SECRET);
        if (decoded?.id) {
          const user = await User.findById(decoded.id).select('role isActive');
          if (user && user.isActive) {
            socket.data.user = { id: String(user._id), role: user.role };
            socket.join(`user:${user._id}`);
          }
        }
      }
    } catch (err) {
      // Invalid token: connection may still use the redacted public room.
    }

    socket.on('join-business-room', async (businessId) => {
      const user = socket.data.user;
      if (!businessId || !user) return;
      if (user.role === 'admin') {
        socket.join(`business:${businessId}`);
        return;
      }
      const business = await Business.findById(businessId).select('owner').catch(() => null);
      if (business && String(business.owner) === user.id) {
        socket.join(`business:${businessId}`);
      }
    });

    socket.on('join-public-room', (businessId) => {
      if (businessId) socket.join(`public:${businessId}`);
    });

    socket.on('join-queue-room', async (queueId) => {
      const user = socket.data.user;
      if (!queueId || !user) return;
      const queue = await Queue.findById(queueId).select('user business').catch(() => null);
      if (!queue) return;
      if (queue.user && String(queue.user) === user.id) {
        socket.join(`queue:${queueId}`);
        return;
      }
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
    isOpen: state.isOpen,
    activeStaff: state.activeStaff,
    waiting: state.waiting,
    beingServed: state.beingServed,
    currentToken: state.currentToken,
    computedAt: state.computedAt,
  };
}

/**
 * Recompute the live queue state for a business and push it:
 *  - business room (owner-authenticated): full queue + state
 *  - public room: redacted summary only
 *  - queue/user rooms: that customer's own position payload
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

    for (const entry of state.queue || []) {
      const payload = { ...entry, businessId };
      if (entry.queueId) ioInstance.to(`queue:${entry.queueId}`).emit('position-update', payload);
      if (entry.userId) ioInstance.to(`user:${entry.userId}`).emit('position-update', payload);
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
