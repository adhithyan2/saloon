const express = require('express');
const { getSalonPublic, getSalonReviews, getSlots, getStyles, recommendStyles } = require('../controllers/customerController');
const { rateLimit } = require('../middleware/rateLimit');

const router = express.Router();

// Standalone single-salon public API. There is no business selection:
// every endpoint resolves the one salon server-side. All public —
// guests browse services/barbers/slots/reviews without an account.
router.get('/', getSalonPublic);
router.get('/styles', getStyles);
router.post('/styles/recommend', rateLimit({ windowMs: 15 * 60 * 1000, max: 120, message: 'Too many style finder requests. Please try again shortly.' }), recommendStyles);
router.get('/reviews', getSalonReviews);
router.get('/slots', getSlots);

module.exports = router;
