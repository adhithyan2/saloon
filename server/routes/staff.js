const express = require('express');
const { getStaffDay } = require('../controllers/staffController');
const { protect, authorize, requireBusinessAccess } = require('../middleware/auth');

const router = express.Router();

// Barber day view: own appointments + own queue only (Phase 2).
router.get('/day', protect, authorize('staff'), requireBusinessAccess, getStaffDay);

module.exports = router;
