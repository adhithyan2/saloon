const jwt = require('jsonwebtoken');
const User = require('../models/User');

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
    next();
  } catch (error) {
    return res.status(401).json({ message: 'Not authorized, token invalid' });
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!roles.includes(req.user.role)) {
      return res.status(403).json({ message: 'Not authorized for this action' });
    }
    next();
  };
};

module.exports = { protect, authorize };

// ---------------------------------------------------------------------------
// Phase 2 permission middleware.
// Owner (role 'business'): full access to the business they own.
// Barber (role 'staff'): only the business they are linked to
// (user.business + user.staffId -> Business.staff subdocument), and within
// it only their own day/queue. Owner-only surfaces (profile/settings,
// reports, staff/service CRUD, payments) stay behind authorize('business').
// ---------------------------------------------------------------------------
const Business = require('../models/Business');
const Queue = require('../models/Queue');

function findStaffMember(business, staffId) {
  return (business?.staff || []).find((m) => String(m._id) === String(staffId)) || null;
}

async function loadBusinessForUser(user) {
  if (!user) return null;
  if (user.role === 'business') return Business.findOne({ owner: user._id });
  if (user.role === 'staff' && user.business) return Business.findById(user.business);
  return null;
}

// Attaches req.business (+ req.staffMember for barbers).
const requireBusinessAccess = async (req, res, next) => {
  try {
    const business = await loadBusinessForUser(req.user);
    if (!business) {
      return res.status(403).json({ message: 'Not authorized for this business' });
    }
    if (req.user.role === 'staff') {
      const member = findStaffMember(business, req.user.staffId);
      if (!member || member.isActive === false) {
        return res.status(403).json({ message: 'Staff account is not active for this business' });
      }
      req.staffMember = member;
    }
    req.business = business;
    return next();
  } catch (error) {
    return next(error);
  }
};

// Owner-only guard with a barber-readable message (settings/reports/etc.).
const requireOwner = (req, res, next) => {
  if (req.user.role !== 'business') {
    return res.status(403).json({ message: 'Only the business owner can do this' });
  }
  return next();
};

// Queue-entry guard: owner may act on any entry in their business; a barber
// only on entries assigned to them (queue.staffId). Attaches req.queueEntry.
// Must run after requireBusinessAccess.
const requireOwnQueue = async (req, res, next) => {
  try {
    if (!req.business) {
      return res.status(403).json({ message: 'Not authorized for this business' });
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
    if (req.user.role === 'staff' && String(queue.staffId || '') !== String(req.user.staffId || '')) {
      return res.status(403).json({ message: 'You can only act on your own queue' });
    }
    req.queueEntry = queue;
    return next();
  } catch (error) {
    return next(error);
  }
};

module.exports.requireBusinessAccess = requireBusinessAccess;
module.exports.requireOwner = requireOwner;
module.exports.requireOwnQueue = requireOwnQueue;
module.exports.loadBusinessForUser = loadBusinessForUser;
module.exports.findStaffMember = findStaffMember;
