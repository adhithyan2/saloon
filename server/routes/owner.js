const express = require('express');
const { getDashboard, getProfile, createOrUpdateProfile, callNext, setQueuePaused, skipCustomer, startService, requeueCustomer, markQueueNoShow, completeAppointment, addWalkIn, approveCheckin, rejectCheckin, addService, updateService, deleteService, addStaff, updateStaff, deleteStaff, checkInAppointment, markNoShow } = require('../controllers/businessController');
const { verifyAppointmentPayment, collectQueuePayment } = require('../controllers/paymentController');
const { protect, authorize, requireBusinessAccess, requireOwnQueue, requireOwner } = require('../middleware/auth');
const {
  createBillFromQueue, createStandaloneBill, listBills, getBill, updateBill,
  recordPayment, recordBillRefund, voidBill, listDues, listPendingAdvances, getDayEnd,
} = require('../controllers/billingController');
const {
  listCustomers, lookupCustomer, createCustomer, getCustomer, updateCustomer,
  mergeCustomer, listBusinessReviews, replyReview, hideReview,
} = require('../controllers/customerProfileController');
const {
  getSalesReport, getMonthlyPL, getBarberPerformance,
  listExpenses, createExpense, updateExpense, deleteExpense,
} = require('../controllers/reportsController');
const {
  listProducts, createProduct, updateProduct, deleteProduct,
  recordStockMovement, listMovements,
} = require('../controllers/inventoryController');

const router = express.Router();

router.get('/dashboard', protect, authorize('owner'), getDashboard);
router.get('/profile', protect, authorize('owner'), getProfile);
router.post('/profile', protect, authorize('owner'), createOrUpdateProfile);
router.put('/profile', protect, authorize('owner'), createOrUpdateProfile);
router.post('/services', protect, authorize('owner'), addService);
router.put('/services/:id', protect, authorize('owner'), updateService);
router.delete('/services/:id', protect, authorize('owner'), deleteService);
// Barbers are salon staff records (no login accounts): owner manages
// the roster here; there is no staff-account surface.
router.post('/staff', protect, authorize('owner'), addStaff);
router.put('/staff/:id', protect, authorize('owner'), updateStaff);
router.delete('/staff/:id', protect, authorize('owner'), deleteStaff);
// Owner operates the whole live queue (barbers have no login).
router.post('/queue/call-next', protect, requireBusinessAccess, callNext);
router.put('/queue/pause', protect, authorize('owner'), setQueuePaused);
router.put('/queue/:id/skip', protect, requireBusinessAccess, requireOwnQueue, skipCustomer);
router.put('/queue/:id/start', protect, requireBusinessAccess, requireOwnQueue, startService);
router.put('/queue/:id/requeue', protect, requireBusinessAccess, requireOwnQueue, requeueCustomer);
router.put('/queue/:id/no-show', protect, requireBusinessAccess, requireOwnQueue, markQueueNoShow);
router.put('/queue/:id/complete', protect, requireBusinessAccess, requireOwnQueue, completeAppointment);
router.post('/queue/:id/collect-payment', protect, authorize('owner'), collectQueuePayment);
router.post('/queue/walkin', protect, authorize('owner'), addWalkIn);
router.put('/appointment/:id/approve-checkin', protect, authorize('owner'), approveCheckin);
router.put('/appointment/:id/reject-checkin', protect, authorize('owner'), rejectCheckin);
router.put('/appointment/:id/checkin', protect, authorize('owner'), checkInAppointment);
router.put('/appointment/:id/no-show', protect, authorize('owner'), markNoShow);
router.put('/appointment/:id/verify-payment', protect, authorize('owner'), verifyAppointmentPayment);
// Phase 4 billing: owner-only (protect rejects non-owner tokens).
router.post('/queue/:id/bill', protect, requireBusinessAccess, requireOwnQueue, createBillFromQueue);
router.post('/bills', protect, requireBusinessAccess, createStandaloneBill);
router.get('/bills', protect, requireBusinessAccess, listBills);
router.get('/bills/:id', protect, requireBusinessAccess, getBill);
router.put('/bills/:id', protect, requireBusinessAccess, updateBill);
router.post('/bills/:id/payments', protect, requireBusinessAccess, recordPayment);
router.post('/bills/:id/refunds', protect, requireBusinessAccess, requireOwner, recordBillRefund);
router.put('/bills/:id/void', protect, requireBusinessAccess, requireOwner, voidBill);
router.get('/dues', protect, requireBusinessAccess, listDues);
router.get('/advances/pending', protect, requireBusinessAccess, requireOwner, listPendingAdvances);
router.get('/day-end', protect, requireBusinessAccess, requireOwner, getDayEnd);


// Phase 5 customer directory + reviews: owner-only.
router.get('/customers', protect, requireBusinessAccess, requireOwner, listCustomers);
router.get('/customers/lookup', protect, requireBusinessAccess, lookupCustomer);
router.post('/customers', protect, requireBusinessAccess, requireOwner, createCustomer);
router.get('/customers/:id', protect, requireBusinessAccess, requireOwner, getCustomer);
router.put('/customers/:id', protect, requireBusinessAccess, requireOwner, updateCustomer);
router.post('/customers/:id/merge', protect, requireBusinessAccess, requireOwner, mergeCustomer);
router.get('/reviews', protect, requireBusinessAccess, requireOwner, listBusinessReviews);
router.put('/reviews/:id/reply', protect, requireBusinessAccess, requireOwner, replyReview);
router.put('/reviews/:id/hide', protect, requireBusinessAccess, requireOwner, hideReview);

// Phase 6 reports/expenses/inventory: owner-only.
router.get('/reports/sales', protect, requireBusinessAccess, requireOwner, getSalesReport);
router.get('/reports/pl', protect, requireBusinessAccess, requireOwner, getMonthlyPL);
router.get('/reports/barbers', protect, requireBusinessAccess, getBarberPerformance);
router.get('/expenses', protect, requireBusinessAccess, requireOwner, listExpenses);
router.post('/expenses', protect, requireBusinessAccess, requireOwner, createExpense);
router.put('/expenses/:id', protect, requireBusinessAccess, requireOwner, updateExpense);
router.delete('/expenses/:id', protect, requireBusinessAccess, requireOwner, deleteExpense);
router.get('/products', protect, requireBusinessAccess, requireOwner, listProducts);
router.post('/products', protect, requireBusinessAccess, requireOwner, createProduct);
router.put('/products/:id', protect, requireBusinessAccess, requireOwner, updateProduct);
router.delete('/products/:id', protect, requireBusinessAccess, requireOwner, deleteProduct);
router.post('/products/:id/stock', protect, requireBusinessAccess, requireOwner, recordStockMovement);
router.get('/products/:id/movements', protect, requireBusinessAccess, requireOwner, listMovements);

module.exports = router;
