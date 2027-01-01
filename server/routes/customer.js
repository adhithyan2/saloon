const express = require('express');
const { getDashboard, getNearbyBusinesses, getExploreBusinesses, getBusinessReviews, getBusinessPublic, verifyQueueToken, updateProfile, getSlots, getCrowdAnalytics, getBestTimes, getExpectedQueue, compareServices } = require('../controllers/customerController');
const { protect } = require('../middleware/auth');
const { createReview, reviewableVisits } = require('../controllers/customerProfileController');

const router = express.Router();

router.get('/dashboard', protect, getDashboard);
router.get('/nearby', protect, getNearbyBusinesses);
router.get('/explore', protect, getExploreBusinesses);
router.get('/reviews/:businessId', protect, getBusinessReviews);
router.get('/public/:businessId', getBusinessPublic);
router.get('/crowd/:businessId', protect, getCrowdAnalytics);
router.get('/best-times/:businessId', protect, getBestTimes);
router.get('/expected-queue/:businessId', protect, getExpectedQueue);
router.get('/compare', protect, compareServices);
router.get('/verify/:queueId', verifyQueueToken);
router.put('/profile', protect, updateProfile);
router.get('/slots', protect, getSlots);

router.post('/reviews', protect, createReview);
router.get('/reviews/reviewable', protect, reviewableVisits);

module.exports = router;
