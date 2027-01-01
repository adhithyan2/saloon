import axios from 'axios';

const API = axios.create({
  baseURL: import.meta.env.PROD ? '/api' : 'http://localhost:5000/api',
  headers: { 'Content-Type': 'application/json' },
});

API.interceptors.request.use((config) => {
  const token = localStorage.getItem('token');
  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

API.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

export const authAPI = {
  login: (data) => API.post('/auth/login', data),
  register: (data) => API.post('/auth/register', data),
  getMe: () => API.get('/auth/me'),
  sendOtp: (phone) => API.post('/auth/send-otp', { phone }),
  verifyPhone: (otp) => API.post('/auth/verify-phone', { otp }),
};

export const appointmentAPI = {
  create: (data) => API.post('/appointments', data),
  getAll: () => API.get('/appointments'),
  getById: (id) => API.get(`/appointments/${id}`),
  cancel: (id) => API.put(`/appointments/${id}/cancel`),
  reschedule: (id, data) => API.put(`/appointments/${id}/reschedule`, data),
  checkIn: (id) => API.put(`/appointments/${id}/checkin`),
  getPayment: (id) => API.get(`/appointments/${id}/payment`),
  pay: (id, data) => API.post(`/appointments/${id}/pay`, data),
};

export const queueAPI = {
  join: (data) => API.post('/queue', data),
  getMyQueue: () => API.get('/queue/my'),
  getStatus: (id) => API.get(`/queue/${id}/status`),
  leave: (id) => API.put(`/queue/${id}/leave`),
  getScan: (id) => API.get(`/queue/${id}/scan`),
};

export const customerAPI = {
  getDashboard: () => API.get('/customer/dashboard'),
  getNearby: (params) => API.get('/customer/nearby', { params }),
  getExplore: (params) => API.get('/customer/explore', { params }),
  getReviews: (businessId) => API.get(`/customer/reviews/${businessId}`),
  getBusinessPublic: (businessId) => API.get(`/customer/public/${businessId}`),
  verifyQueueToken: (queueId) => API.get(`/customer/verify/${queueId}`),
  updateProfile: (data) => API.put('/customer/profile', data),
  getSlots: (params) => API.get('/customer/slots', { params }),
  getBestTimes: (businessId) => API.get(`/customer/best-times/${businessId}`),
  getCrowdAnalytics: (businessId) => API.get(`/customer/crowd/${businessId}`),
  getExpectedQueue: (businessId, params) => API.get(`/customer/expected-queue/${businessId}`, { params }),
  compareServices: (params) => API.get('/customer/compare', { params }),
  // Phase 5 reviews
  createReview: (data) => API.post('/customer/reviews', data),
  getReviewableVisits: () => API.get('/customer/reviews/reviewable'),
};

export const businessAPI = {
  getDashboard: () => API.get('/business/dashboard'),
  getProfile: () => API.get('/business/profile'),
  createOrUpdateProfile: (data) => API.put('/business/profile', data),
  getAnalytics: () => API.get('/business/analytics'),
  getCrowdAnalytics: () => API.get('/business/crowd-analytics'),
  addService: (data) => API.post('/business/services', data),
  updateService: (id, data) => API.put(`/business/services/${id}`, data),
  deleteService: (id) => API.delete(`/business/services/${id}`),
  addStaff: (data) => API.post('/business/staff', data),
  updateStaff: (id, data) => API.put(`/business/staff/${id}`, data),
  deleteStaff: (id) => API.delete(`/business/staff/${id}`),
  callNext: () => API.post('/business/queue/call-next'),
  setQueuePaused: (paused) => API.put('/business/queue/pause', { paused }),
  skipCustomer: (id) => API.put(`/business/queue/${id}/skip`),
  startService: (id) => API.put(`/business/queue/${id}/start`),
  requeueCustomer: (id) => API.put(`/business/queue/${id}/requeue`),
  markQueueNoShow: (id) => API.put(`/business/queue/${id}/no-show`),
  completeAppointment: (id, data) => API.put(`/business/queue/${id}/complete`, data || {}),
  collectQueuePayment: (id, data) => API.post(`/business/queue/${id}/collect-payment`, data),
  addWalkIn: (data) => API.post('/business/queue/walkin', data),
  approveCheckin: (id) => API.put(`/business/appointment/${id}/approve-checkin`),
  rejectCheckin: (id) => API.put(`/business/appointment/${id}/reject-checkin`),
  checkInAppointment: (id) => API.put(`/business/appointment/${id}/checkin`),
  markNoShow: (id) => API.put(`/business/appointment/${id}/no-show`),
  verifyPayment: (id, status) => API.put(`/business/appointment/${id}/verify-payment`, { status }),
  getStaffAccounts: () => API.get('/business/staff-accounts'),
  createStaffAccount: (data) => API.post('/business/staff-accounts', data),
  updateStaffAccount: (userId, data) => API.put(`/business/staff-accounts/${userId}`, data),
  // Phase 4 billing (barber access scoped server-side to own bills)
  createQueueBill: (queueId, data) => API.post(`/business/queue/${queueId}/bill`, data),
  createBill: (data) => API.post('/business/bills', data),
  getBills: (params) => API.get('/business/bills', { params }),
  getBill: (id) => API.get(`/business/bills/${id}`),
  updateBill: (id, data) => API.put(`/business/bills/${id}`, data),
  recordBillPayment: (id, data) => API.post(`/business/bills/${id}/payments`, data),
  refundBill: (id, data) => API.post(`/business/bills/${id}/refunds`, data),
  voidBill: (id) => API.put(`/business/bills/${id}/void`),
  getDues: () => API.get('/business/dues'),
  getPendingAdvances: () => API.get('/business/advances/pending'),
  getDayEnd: (date) => API.get('/business/day-end', { params: date ? { date } : {} }),
  // Phase 5 customer directory + review moderation (owner-only server-side)
  getCustomers: (params) => API.get('/business/customers', { params }),
  lookupCustomer: (phone) => API.get('/business/customers/lookup', { params: { phone } }),
  createCustomer: (data) => API.post('/business/customers', data),
  getCustomer: (id) => API.get(`/business/customers/${id}`),
  updateCustomer: (id, data) => API.put(`/business/customers/${id}`, data),
  mergeCustomer: (id, sourceId) => API.post(`/business/customers/${id}/merge`, { sourceId }),
  linkCustomerUser: (id) => API.post(`/business/customers/${id}/link-user`),
  getBusinessReviews: () => API.get('/business/reviews'),
  replyReview: (id, text) => API.put(`/business/reviews/${id}/reply`, { text }),
  hideReview: (id, isHidden) => API.put(`/business/reviews/${id}/hide`, { isHidden }),
  // Phase 6 reports/expenses/inventory (owner-only; barber performance own row)
  getSalesReport: (params) => API.get('/business/reports/sales', { params }),
  getSalesCsv: (params) => API.get('/business/reports/sales', { params: { ...params, format: 'csv' }, responseType: 'blob' }),
  getMonthlyPL: (params) => API.get('/business/reports/pl', { params }),
  getPlCsv: (params) => API.get('/business/reports/pl', { params: { ...params, format: 'csv' }, responseType: 'blob' }),
  getBarberPerformance: (params) => API.get('/business/reports/barbers', { params }),
  getExpenses: (params) => API.get('/business/expenses', { params }),
  getExpensesCsv: (params) => API.get('/business/expenses', { params: { ...params, format: 'csv' }, responseType: 'blob' }),
  createExpense: (data) => API.post('/business/expenses', data),
  updateExpense: (id, data) => API.put(`/business/expenses/${id}`, data),
  deleteExpense: (id) => API.delete(`/business/expenses/${id}`),
  getProducts: (params) => API.get('/business/products', { params }),
  createProduct: (data) => API.post('/business/products', data),
  updateProduct: (id, data) => API.put(`/business/products/${id}`, data),
  deleteProduct: (id) => API.delete(`/business/products/${id}`),
  recordStockMovement: (id, data) => API.post(`/business/products/${id}/stock`, data),
  getProductMovements: (id) => API.get(`/business/products/${id}/movements`),
};

export const staffAPI = {
  getDay: () => API.get('/staff/day'),
};

export const smartArrivalAPI = {
  getRecommendation: (params) => API.get('/smart-arrival/recommendation', { params }),
};

export const mapsAPI = {
  getRoute: (params) => API.get('/maps/route', { params }),
};

export const notificationAPI = {
  getAll: () => API.get('/notifications'),
  getMessageLogs: () => API.get('/notifications/logs'),
  markRead: (id) => API.put(`/notifications/${id}/read`),
  markAllRead: () => API.put('/notifications/read-all'),
};

export const uploadAPI = {
  uploadImage: (file) => {
    const fd = new FormData();
    fd.append('image', file);
    return API.post('/uploads', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
  deleteImage: (url) => API.post('/uploads/delete', { url }),
};

export const imageUrl = (path) => {
  if (!path) return '';
  if (path.startsWith('http')) return path;
  const base = import.meta.env.PROD ? '' : 'http://localhost:5000';
  return `${base}${path}`;
};

export const adminAPI = {
  getUsers: () => API.get('/admin/users'),
  getBusinesses: () => API.get('/admin/businesses'),
  getReports: () => API.get('/admin/reports'),
  setApproval: (id, status) => API.put(`/admin/businesses/${id}/approval`, { status }),
};
