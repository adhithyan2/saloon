const express = require('express');
const { getDashboard, getProfile, createOrUpdateProfile, callNext, setQueuePaused, skipCustomer, startService, requeueCustomer, markQueueNoShow, completeAppointment, getAnalytics, addWalkIn, approveCheckin, rejectCheckin, addService, updateService, deleteService, addStaff, updateStaff, deleteStaff, checkInAppointment, markNoShow, getCrowdAnalytics } = require('../controllers/businessController');
const { verifyAppointmentPayment, collectQueuePayment } = require('../controllers/paymentController');
const { listStaffAccounts, createStaffAccount, updateStaffAccount } = require('../controllers/staffController');
const { protect, authorize, requireBusinessAccess, requireOwnQueue, requireOwner } = require('../middleware/auth');
const {
  createBillFromQueue, createStandaloneBill, listBills, getBill, updateBill,
  recordPayment, recordBillRefund, voidBill, listDues, listPendingAdvances, getDayEnd,
} = require('../controllers/billingController');
const {
  listCustomers, lookupCustomer, createCustomer, getCustomer, updateCustomer,
  mergeCustomer, linkCustomerUser, listBusinessReviews, replyReview, hideReview,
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

router.get('/dashboard', protect, authorize('business'), getDashboard);
router.get('/profile', protect, authorize('business'), getProfile);
router.post('/profile', protect, authorize('business'), createOrUpdateProfile);
router.put('/profile', protect, authorize('business'), createOrUpdateProfile);
router.get('/analytics', protect, authorize('business'), getAnalytics);
router.get('/crowd-analytics', protect, authorize('business'), getCrowdAnalytics);
router.post('/services', protect, authorize('business'), addService);
router.put('/services/:id', protect, authorize('business'), updateService);
router.delete('/services/:id', protect, authorize('business'), deleteService);
router.post('/staff', protect, authorize('business'), addStaff);
router.get('/staff-accounts', protect, authorize('business'), listStaffAccounts);
router.post('/staff-accounts', protect, authorize('business'), createStaffAccount);
router.put('/staff-accounts/:userId', protect, authorize('business'), updateStaffAccount);
router.put('/staff/:id', protect, authorize('business'), updateStaff);
router.delete('/staff/:id', protect, authorize('business'), deleteStaff);
// Phase 3: owner calls salon-wide, barber calls only their own queue.
router.post('/queue/call-next', protect, requireBusinessAccess, callNext);
router.put('/queue/pause', protect, authorize('business'), setQueuePaused);
router.put('/queue/:id/skip', protect, requireBusinessAccess, requireOwnQueue, skipCustomer);
router.put('/queue/:id/start', protect, requireBusinessAccess, requireOwnQueue, startService);
router.put('/queue/:id/requeue', protect, requireBusinessAccess, requireOwnQueue, requeueCustomer);
router.put('/queue/:id/no-show', protect, requireBusinessAccess, requireOwnQueue, markQueueNoShow);
router.put('/queue/:id/complete', protect, requireBusinessAccess, requireOwnQueue, completeAppointment);
router.post('/queue/:id/collect-payment', protect, authorize('business'), collectQueuePayment);
router.post('/queue/walkin', protect, authorize('business'), addWalkIn);
router.put('/appointment/:id/approve-checkin', protect, authorize('business'), approveCheckin);
router.put('/appointment/:id/reject-checkin', protect, authorize('business'), rejectCheckin);
router.put('/appointment/:id/checkin', protect, authorize('business'), checkInAppointment);
router.put('/appointment/:id/no-show', protect, authorize('business'), markNoShow);
router.put('/appointment/:id/verify-payment', protect, authorize('business'), verifyAppointmentPayment);
// Phase 4 billing: owner everything; barber own bills/payments only
// (enforced in billingController), refunds/void/advances/day-end owner-only.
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


// Phase 5 customer directory + reviews: owner-only, except the minimal
// repeat-customer lookup hint (owner/barber, no directory access).
router.get('/customers', protect, requireBusinessAccess, requireOwner, listCustomers);
router.get('/customers/lookup', protect, requireBusinessAccess, lookupCustomer);
router.post('/customers', protect, requireBusinessAccess, requireOwner, createCustomer);
router.get('/customers/:id', protect, requireBusinessAccess, requireOwner, getCustomer);
router.put('/customers/:id', protect, requireBusinessAccess, requireOwner, updateCustomer);
router.post('/customers/:id/merge', protect, requireBusinessAccess, requireOwner, mergeCustomer);
router.post('/customers/:id/link-user', protect, requireBusinessAccess, requireOwner, linkCustomerUser);
router.get('/reviews', protect, requireBusinessAccess, requireOwner, listBusinessReviews);
router.put('/reviews/:id/reply', protect, requireBusinessAccess, requireOwner, replyReview);
router.put('/reviews/:id/hide', protect, requireBusinessAccess, requireOwner, hideReview);

// Phase 6 reports/expenses/inventory: owner-only, except barber
// performance where a barber sees only their own row (controller-scoped).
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
