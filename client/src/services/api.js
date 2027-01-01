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
    // Only the owner area bounces to login on 401. Guests (home / book /
    // track) must never be pushed into a login flow.
    if (error.response?.status === 401 && window.location.pathname.startsWith('/owner')) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

/** Owner-only auth. Customers never log in. */
export const authAPI = {
  login: (data) => API.post('/auth/login', data),
  getMe: () => API.get('/auth/me'),
};

/** Public salon data + slots (no auth). */
export const salonAPI = {
  getSalon: () => API.get('/salon'),
  getReviews: () => API.get('/salon/reviews'),
  getStyles: () => API.get('/salon/styles'),
  recommendStyles: (answers) => API.post('/salon/styles/recommend', { answers }),
  getSlots: (params) => API.get('/salon/slots', { params }),
  verifyQueueToken: (queueId) => API.get(`/salon/verify/${queueId}`),
};

/** Guest booking / queue / tracking (no auth, phone is the identity). */
export const guestAPI = {
  book: (data) => API.post('/guest/book', data),
  joinQueue: (data) => API.post('/guest/queue/join', data),
  track: (queueId, phone) => API.get(`/guest/track/${queueId}`, { params: phone ? { phone } : {} }),
  // Style-finder selfie, uploaded ONLY with explicit share consent.
  uploadPhoto: (blob) => {
    const fd = new FormData();
    fd.append('image', blob, 'selfie.jpg');
    return API.post('/guest/photo', fd, { headers: { 'Content-Type': 'multipart/form-data' } });
  },
};

export const ownerAPI = {
  getDashboard: () => API.get('/owner/dashboard'),
  getProfile: () => API.get('/owner/profile'),
  createOrUpdateProfile: (data) => API.put('/owner/profile', data),
  addService: (data) => API.post('/owner/services', data),
  updateService: (id, data) => API.put(`/owner/services/${id}`, data),
  deleteService: (id) => API.delete(`/owner/services/${id}`),
  addStaff: (data) => API.post('/owner/staff', data),
  updateStaff: (id, data) => API.put(`/owner/staff/${id}`, data),
  deleteStaff: (id) => API.delete(`/owner/staff/${id}`),
  callNext: () => API.post('/owner/queue/call-next'),
  setQueuePaused: (paused) => API.put('/owner/queue/pause', { paused }),
  skipCustomer: (id) => API.put(`/owner/queue/${id}/skip`),
  startService: (id) => API.put(`/owner/queue/${id}/start`),
  requeueCustomer: (id) => API.put(`/owner/queue/${id}/requeue`),
  markQueueNoShow: (id) => API.put(`/owner/queue/${id}/no-show`),
  completeAppointment: (id, data) => API.put(`/owner/queue/${id}/complete`, data || {}),
  collectQueuePayment: (id, data) => API.post(`/owner/queue/${id}/collect-payment`, data),
  addWalkIn: (data) => API.post('/owner/queue/walkin', data),
  approveCheckin: (id) => API.put(`/owner/appointment/${id}/approve-checkin`),
  rejectCheckin: (id) => API.put(`/owner/appointment/${id}/reject-checkin`),
  checkInAppointment: (id) => API.put(`/owner/appointment/${id}/checkin`),
  markNoShow: (id) => API.put(`/owner/appointment/${id}/no-show`),
  verifyPayment: (id, status) => API.put(`/owner/appointment/${id}/verify-payment`, { status }),
  // Billing
  createQueueBill: (queueId, data) => API.post(`/owner/queue/${queueId}/bill`, data),
  createBill: (data) => API.post('/owner/bills', data),
  getBills: (params) => API.get('/owner/bills', { params }),
  getBill: (id) => API.get(`/owner/bills/${id}`),
  updateBill: (id, data) => API.put(`/owner/bills/${id}`, data),
  recordBillPayment: (id, data) => API.post(`/owner/bills/${id}/payments`, data),
  refundBill: (id, data) => API.post(`/owner/bills/${id}/refunds`, data),
  voidBill: (id) => API.put(`/owner/bills/${id}/void`),
  getDues: () => API.get('/owner/dues'),
  getPendingAdvances: () => API.get('/owner/advances/pending'),
  getDayEnd: (date) => API.get('/owner/day-end', { params: date ? { date } : {} }),
  // Customer directory (regulars) + review moderation
  getCustomers: (params) => API.get('/owner/customers', { params }),
  lookupCustomer: (phone) => API.get('/owner/customers/lookup', { params: { phone } }),
  createCustomer: (data) => API.post('/owner/customers', data),
  getCustomer: (id) => API.get(`/owner/customers/${id}`),
  updateCustomer: (id, data) => API.put(`/owner/customers/${id}`, data),
  mergeCustomer: (id, sourceId) => API.post(`/owner/customers/${id}/merge`, { sourceId }),
  getBusinessReviews: () => API.get('/owner/reviews'),
  replyReview: (id, text) => API.put(`/owner/reviews/${id}/reply`, { text }),
  hideReview: (id, isHidden) => API.put(`/owner/reviews/${id}/hide`, { isHidden }),
  // Reports / expenses / inventory
  getSalesReport: (params) => API.get('/owner/reports/sales', { params }),
  getSalesCsv: (params) => API.get('/owner/reports/sales', { params: { ...params, format: 'csv' }, responseType: 'blob' }),
  getMonthlyPL: (params) => API.get('/owner/reports/pl', { params }),
  getPlCsv: (params) => API.get('/owner/reports/pl', { params: { ...params, format: 'csv' }, responseType: 'blob' }),
  getBarberPerformance: (params) => API.get('/owner/reports/barbers', { params }),
  getExpenses: (params) => API.get('/owner/expenses', { params }),
  getExpensesCsv: (params) => API.get('/owner/expenses', { params: { ...params, format: 'csv' }, responseType: 'blob' }),
  createExpense: (data) => API.post('/owner/expenses', data),
  updateExpense: (id, data) => API.put(`/owner/expenses/${id}`, data),
  deleteExpense: (id) => API.delete(`/owner/expenses/${id}`),
  getProducts: (params) => API.get('/owner/products', { params }),
  createProduct: (data) => API.post('/owner/products', data),
  updateProduct: (id, data) => API.put(`/owner/products/${id}`, data),
  deleteProduct: (id) => API.delete(`/owner/products/${id}`),
  recordStockMovement: (id, data) => API.post(`/owner/products/${id}/stock`, data),
  getProductMovements: (id) => API.get(`/owner/products/${id}/movements`),
};

export const notificationAPI = {
  getMessageLogs: () => API.get('/notifications/logs'),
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
