export const COLORS = {
  primary: '#4F46E5',
  secondary: '#6366F1',
  accent: '#8B5CF6',
  success: '#10B981',
  warning: '#F59E0B',
  danger: '#EF4444',
};

export const API_URL = import.meta.env.VITE_API_URL || '/api';

// Phase 7: single-salon deployment mode. Hides generic marketplace
// surfaces (explore/nearby, landing pricing/for-businesses) while
// keeping the code paths intact for multi-business mode.
// Set VITE_SALON_MODE=true and VITE_SALON_NAME to the real salon name
// at deploy time — the default below is an obvious placeholder.
export const SALON_MODE = import.meta.env.VITE_SALON_MODE === 'true';
export const SALON_NAME = import.meta.env.VITE_SALON_NAME || 'PLACEHOLDER Mens Salon';

export const SERVICES = [
  { id: 'hospitals', name: 'Hospitals', icon: 'FaHospital', color: '#EF4444' },
  { id: 'clinics', name: 'Dental Clinics', icon: 'FaTooth', color: '#8B5CF6' },
  { id: 'salons', name: 'Salons', icon: 'FaCut', color: '#EC4899' },
  { id: 'restaurants', name: 'Restaurants', icon: 'FaUtensils', color: '#F59E0B' },
  { id: 'offices', name: 'Government Offices', icon: 'FaLandmark', color: '#10B981' },
  { id: 'laboratories', name: 'Laboratories', icon: 'FaFlask', color: '#3B82F6' },
];

export const QUEUE_STATUS = {
  WAITING: 'waiting',
  CALLED: 'called',
  COMPLETED: 'completed',
  SKIPPED: 'skipped',
  CANCELLED: 'cancelled',
};
