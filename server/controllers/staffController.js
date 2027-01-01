const User = require('../models/User');
const Business = require('../models/Business');
const Appointment = require('../models/Appointment');
const Queue = require('../models/Queue');
const { getTodayRange, istDateKey } = require('../utils/helpers');
const { orderQueue, queuePolicyOf, decorateEntry, tokenLabel } = require('../services/queueService');

// ---------------------------------------------------------------------------
// Phase 2: owner-created barber logins + barber day view.
//
// A barber login is a normal User with role 'staff', linked to one business
// and one Business.staff subdocument (user.business + user.staffId). Only
// the owner creates/resets/deactivates these accounts; registration can
// never self-select 'staff'. Passwords are set by the owner, hashed by the
// User pre-save hook, and never returned, printed, or logged.
// ---------------------------------------------------------------------------

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function accountSummary(user) {
  return {
    _id: user._id,
    name: user.name,
    email: user.email,
    phone: user.phone || '',
    role: user.role,
    business: user.business,
    staffId: user.staffId,
    isActive: user.isActive !== false,
    createdAt: user.createdAt,
  };
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 8) {
    return 'Password must be at least 8 characters';
  }
  if (password.length > 128) return 'Password must be at most 128 characters';
  return null;
}

async function loadOwnedBusiness(req, res) {
  const business = await Business.findOne({ owner: req.user._id });
  if (!business) {
    res.status(404).json({ message: 'Business not found' });
    return null;
  }
  return business;
}

// GET /api/business/staff-accounts (owner)
exports.listStaffAccounts = async (req, res, next) => {
  try {
    const business = await loadOwnedBusiness(req, res);
    if (!business) return;
    const accounts = await User.find({ business: business._id, role: 'staff' })
      .select('name email phone role business staffId isActive createdAt')
      .sort({ createdAt: 1 });
    res.json({ accounts: accounts.map(accountSummary) });
  } catch (error) {
    next(error);
  }
};

// POST /api/business/staff-accounts (owner) { staffId, email, password }
exports.createStaffAccount = async (req, res, next) => {
  try {
    const business = await loadOwnedBusiness(req, res);
    if (!business) return;

    const { staffId, email, password } = req.body || {};
    const member = (business.staff || []).find((m) => String(m._id) === String(staffId));
    if (!member) {
      return res.status(404).json({ message: 'Staff member not found' });
    }
    const cleanEmail = String(email || '').trim().toLowerCase();
    if (!EMAIL_RE.test(cleanEmail)) {
      return res.status(400).json({ message: 'A valid email is required for the barber login' });
    }
    const passwordError = validatePassword(password);
    if (passwordError) return res.status(400).json({ message: passwordError });

    const existingLogin = await User.findOne({ business: business._id, staffId: member._id, role: 'staff' });
    if (existingLogin) {
      return res.status(400).json({ message: 'This staff member already has a login' });
    }
    const emailTaken = await User.findOne({ email: cleanEmail });
    if (emailTaken) {
      return res.status(400).json({ message: 'Email already registered' });
    }

    const user = await User.create({
      name: member.name,
      email: cleanEmail,
      password,
      role: 'staff',
      phone: member.phone || '',
      business: business._id,
      staffId: member._id,
      isActive: true,
    });
    res.status(201).json({ account: accountSummary(user) });
  } catch (error) {
    next(error);
  }
};

// PUT /api/business/staff-accounts/:userId (owner)
// { password } resets the password; { isActive } deactivates/reactivates.
// A deactivated barber cannot log in (auth login + protect isActive checks).
exports.updateStaffAccount = async (req, res, next) => {
  try {
    const business = await loadOwnedBusiness(req, res);
    if (!business) return;

    const user = await User.findById(req.params.userId);
    if (!user || user.role !== 'staff' || String(user.business) !== String(business._id)) {
      return res.status(404).json({ message: 'Staff account not found' });
    }

    const { password, isActive, email } = req.body || {};
    if (password !== undefined) {
      const passwordError = validatePassword(password);
      if (passwordError) return res.status(400).json({ message: passwordError });
      user.password = password; // hashed by User pre-save hook
    }
    if (email !== undefined) {
      const cleanEmail = String(email || '').trim().toLowerCase();
      if (!EMAIL_RE.test(cleanEmail)) {
        return res.status(400).json({ message: 'A valid email is required' });
      }
      if (cleanEmail !== user.email) {
        const emailTaken = await User.findOne({ email: cleanEmail });
        if (emailTaken) return res.status(400).json({ message: 'Email already registered' });
        user.email = cleanEmail;
      }
    }
    if (isActive !== undefined) user.isActive = Boolean(isActive);

    await user.save();
    res.json({ account: accountSummary(user) });
  } catch (error) {
    next(error);
  }
};

// GET /api/staff/day (barber) — today's own appointments + own queue only.
// Runs after protect + requireBusinessAccess (req.business/req.staffMember).
exports.getStaffDay = async (req, res, next) => {
  try {
    if (req.user.role !== 'staff') {
      return res.status(403).json({ message: 'Only staff can view the staff day page' });
    }
    const business = req.business;
    const member = req.staffMember;
    const { start, end } = getTodayRange();

    const appointments = await Appointment.find({
      business: business._id,
      staffId: req.user.staffId,
      date: { $gte: start, $lte: end },
      status: { $in: ['confirmed', 'check_in_requested', 'checked_in', 'completed'] },
    })
      .populate('user', 'name phone')
      .sort({ timeSlot: 1 });

    const rawQueue = await Queue.find({
      business: business._id,
      staffId: req.user.staffId,
      queueDate: { $gte: start, $lte: end },
      status: { $ne: 'cancelled' },
    })
      .populate('user', 'name phone')
      .populate('appointment', 'date timeSlot')
      .sort({ tokenNumber: 1 });
    // Phase 3: same merge-policy ordering as the owner queue.
    const queue = orderQueue(rawQueue, queuePolicyOf(business), {
      gracePeriodMin: business.appointmentSettings?.gracePeriodMin,
    }).map((q) => decorateEntry(q, business));

    res.json({
      date: istDateKey(),
      business: { _id: business._id, name: business.name, settings: business.settings, queueSettings: business.queueSettings },
      queuePaused: Boolean(business.queueSettings?.isPaused),
      queueMergePolicy: queuePolicyOf(business),
      staff: {
        _id: member._id,
        name: member.name,
        role: member.role || '',
        services: member.services || [],
      },
      appointments: appointments.map((a) => {
        const plain = typeof a.toObject === 'function' ? a.toObject() : { ...a };
        return { ...plain, tokenLabel: tokenLabel(business, plain.tokenNumber) };
      }),
      queue,
      stats: {
        appointments: appointments.length,
        waiting: queue.filter((q) => q.status === 'waiting').length,
        called: queue.filter((q) => q.status === 'called').length,
        inService: queue.filter((q) => q.status === 'in_service').length,
        completed: queue.filter((q) => q.status === 'completed').length,
        noShow: queue.filter((q) => q.status === 'no_show').length,
      },
    });
  } catch (error) {
    next(error);
  }
};

exports.__test = { accountSummary, validatePassword };
