const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Business = require('../models/Business');
const Queue = require('../models/Queue');

/**
 * Owner-only authentication (guest-booking product).
 *
 * Customers have no account and barbers have no login, so every
 * authenticated route is the salon owner's. `protect` rejects legacy
 * customer/staff tokens outright, which closes every authenticated
 * surface to them even if an old JWT is still floating around.
 */

const OWNER_ONLY_MESSAGE = 'Only the salon owner can sign in. Customers book without an account — just name and phone number.';

const protect = async (req, res, next) => {
  let token;
  if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
    token = req.headers.authorization.split(' ')[1];
  }

  if (!token) {
    return res.status(401).json({ message: 'Not authorized, no token' });
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.user = await User.findById(decoded.id);
    if (!req.user) {
      return res.status(401).json({ message: 'User not found' });
    }
    if (!req.user.isActive) {
      return res.status(403).json({ message: 'Account deactivated' });
    }
    if (req.user.role !== 'owner') {
      return res.status(403).json({ message: OWNER_ONLY_MESSAGE, code: 'OWNER_ONLY' });
    }
    return next();
  } catch (error) {
    return res.status(401).json({ message: 'Not authorized, token invalid' });
  }
};

const authorize = (...roles) => (req, res, next) => {
  if (!roles.includes(req.user.role)) {
    return res.status(403).json({ message: 'Not authorized for this action' });
  }
  return next();
};

async function loadBusinessForUser(user) {
  if (!user || user.role !== 'owner') return null;
  return Business.findOne({ owner: user._id });
}

// Attaches req.business (the owner's salon). Owner-only by construction:
// protect has already rejected non-owner tokens.
const requireBusinessAccess = async (req, res, next) => {
  try {
    const business = await loadBusinessForUser(req.user);
    if (!business) {
      return res.status(403).json({ message: 'Not authorized for this salon' });
    }
    req.business = business;
    return next();
  } catch (error) {
    return next(error);
  }
};

// Owner-only guard (settings/reports/money surfaces).
const requireOwner = (req, res, next) => {
  if (req.user.role !== 'owner') {
    return res.status(403).json({ message: 'Only the salon owner can do this' });
  }
  return next();
};

// Queue-entry guard: the owner may act on any entry in their salon.
// Attaches req.queueEntry. Must run after requireBusinessAccess.
const requireOwnQueue = async (req, res, next) => {
  try {
    if (!req.business) {
      return res.status(403).json({ message: 'Not authorized for this salon' });
    }
    let query = Queue.findById(req.params.id);
    if (query && typeof query.populate === 'function') {
      query = query.populate('user', 'name email phone phoneVerified');
    }
    const queue = await query;
    if (!queue) {
      return res.status(404).json({ message: 'Queue entry not found' });
    }
    if (String(queue.business) !== String(req.business._id)) {
      return res.status(403).json({ message: 'Not authorized for this queue entry' });
    }
    req.queueEntry = queue;
    return next();
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  protect,
  authorize,
  requireBusinessAccess,
  requireOwner,
  requireOwnQueue,
  loadBusinessForUser,
  OWNER_ONLY_MESSAGE,
};
