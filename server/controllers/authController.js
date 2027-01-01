const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const { sendViaProvider, logMessage } = require('../services/notificationService');

const generateToken = (id) => {
  return jwt.sign({ id }, process.env.JWT_SECRET, {
    expiresIn: process.env.JWT_EXPIRES_IN || '7d',
  });
};

const hashOtp = (otp) => crypto.createHash('sha256').update(String(otp)).digest('hex');

const normalizePhone = (phone) => {
  const clean = String(phone).replace(/[^0-9+]/g, '');
  if (clean.startsWith('+')) return clean;
  if (clean.length === 10) return `+91${clean}`;
  return clean;
};

exports.register = async (req, res, next) => {
  try {
    const { name, email, password, role, phone } = req.body;
    const safeRole = ['customer', 'business'].includes(role) ? role : 'customer';

    const existingUser = await User.findOne({ email });
    if (existingUser) {
      return res.status(400).json({ message: 'Email already registered' });
    }

    const user = await User.create({
      name,
      email,
      password,
      role: safeRole,
      phone: phone || '',
    });
    const token = generateToken(user._id);

    res.status(201).json({
      token,
      user: user.toJSON(),
    });
  } catch (error) {
    next(error);
  }
};

exports.login = async (req, res, next) => {
  try {
    const { email, password } = req.body;

    const user = await User.findOne({ email });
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

    const token = generateToken(user._id);

    res.json({
      token,
      user: user.toJSON(),
    });
  } catch (error) {
    next(error);
  }
};

exports.getMe = async (req, res) => {
  res.json({ user: req.user.toJSON() });
};

exports.sendPhoneOtp = async (req, res, next) => {
  try {
    const { phone } = req.body;
    if (!phone || String(phone).trim().length < 7) {
      return res.status(400).json({ message: 'Please provide a valid phone number' });
    }

    const otp = String(crypto.randomInt(100000, 1000000));
    req.user.phone = normalizePhone(phone);
    req.user.phoneOtp = hashOtp(otp);
    req.user.phoneOtpExpires = new Date(Date.now() + 10 * 60 * 1000);
    req.user.phoneOtpAttempts = 0;
    await req.user.save();

    const channel = process.env.SMS_CHANNEL === 'whatsapp' ? 'whatsapp' : 'sms';
    const body = `QueueBook: Your verification code is ${otp}. It expires in 10 minutes.`;
    const result = await sendViaProvider({ to: req.user.phone, body, channel, sensitive: true });
    await logMessage({
      user: req.user._id,
      type: 'otp',
      channel,
      to: req.user.phone,
      // Phase 0: never persist OTP codes in message logs.
      content: 'QueueBook: verification code sent (redacted)',
      status: result.ok ? 'sent' : 'failed',
      provider: result.provider,
      providerMessageId: result.messageId,
      error: result.error,
    });

    res.json({ message: 'Verification code sent' });
  } catch (error) {
    next(error);
  }
};

exports.verifyPhone = async (req, res, next) => {
  try {
    const { otp } = req.body;
    if (!otp) {
      return res.status(400).json({ message: 'Please provide the verification code' });
    }

    const MAX_OTP_ATTEMPTS = 5;
    if ((req.user.phoneOtpAttempts || 0) >= MAX_OTP_ATTEMPTS) {
      return res.status(429).json({ message: 'Too many incorrect attempts. Please request a new verification code.' });
    }

    const expired = !req.user.phoneOtpExpires || new Date() > req.user.phoneOtpExpires;
    const valid = req.user.phoneOtp && req.user.phoneOtp === hashOtp(otp);

    if (expired || !valid) {
      req.user.phoneOtpAttempts = (req.user.phoneOtpAttempts || 0) + 1;
      await req.user.save();
      return res.status(400).json({ message: 'Invalid or expired verification code' });
    }

    req.user.phoneVerified = true;
    req.user.phoneOtp = '';
    req.user.phoneOtpExpires = null;
    req.user.phoneOtpAttempts = 0;
    await req.user.save();

    res.json({ message: 'Phone verified', user: req.user.toJSON() });
  } catch (error) {
    next(error);
  }
};
