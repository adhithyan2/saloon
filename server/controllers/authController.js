const jwt = require('jsonwebtoken');
const User = require('../models/User');

/**
 * Owner-only authentication.
 *
 * Customers never create an account: they book / join the queue as
 * guests with name + phone (see guestController) and track their token
 * by phone. Barbers are staff records on the salon profile, not login
 * accounts. The single login is the salon owner (businessman), created
 * by the setup script, who sees amounts, regular customers and the
 * live queue on the dashboard.
 */

const generateToken = (id) => jwt.sign({ id }, process.env.JWT_SECRET, {
  expiresIn: process.env.JWT_EXPIRES_IN || '7d',
});

const OWNER_ONLY_MESSAGE = 'Only the salon owner can sign in. Customers book without an account — just name and phone number.';

// Registration is closed for everyone; the owner account comes from setup.
exports.register = async (req, res) => {
  res.status(410).json({
    message: 'Registration is closed. Customers book without an account; the salon owner signs in with the owner account.',
    code: 'REGISTRATION_DISABLED',
  });
};

exports.login = async (req, res, next) => {
  try {
    const { email, password } = req.body || {};
    if (!email || !password) {
      return res.status(400).json({ message: 'Email and password are required' });
    }

    const user = await User.findOne({ email: String(email).trim().toLowerCase() });
    if (!user) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    const isMatch = await user.comparePassword(password);
    if (!isMatch) {
      return res.status(401).json({ message: 'Invalid email or password' });
    }

    if (!user.isActive) {
      return res.status(403).json({ message: 'Account deactivated' });
    }

    // Legacy customer/staff accounts (pre guest-booking) can no longer
    // sign in at all — there is no customer or barber login surface.
    if (user.role !== 'owner') {
      return res.status(403).json({ message: OWNER_ONLY_MESSAGE, code: 'OWNER_ONLY' });
    }

    const token = generateToken(user._id);
    return res.json({ token, user: user.toJSON() });
  } catch (error) {
    return next(error);
  }
};

exports.getMe = async (req, res) => {
  res.json({ user: req.user.toJSON() });
};

exports.OWNER_ONLY_MESSAGE = OWNER_ONLY_MESSAGE;
