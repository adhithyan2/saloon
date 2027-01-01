const express = require('express');
const { register, login, getMe, sendPhoneOtp, verifyPhone } = require('../controllers/authController');
const { protect } = require('../middleware/auth');
const { rateLimit } = require('../middleware/rateLimit');

const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 20, message: 'Too many login attempts. Please try again in 15 minutes.' });
const registerLimiter = rateLimit({ windowMs: 60 * 60 * 1000, max: 20, message: 'Too many registration attempts. Please try again later.' });
const otpLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 10, message: 'Too many verification attempts. Please try again in 15 minutes.' });

const router = express.Router();

router.post('/register', registerLimiter, register);
router.post('/login', loginLimiter, login);
router.post('/send-otp', protect, otpLimiter, sendPhoneOtp);
router.post('/verify-phone', protect, otpLimiter, verifyPhone);
router.get('/me', protect, getMe);

module.exports = router;
