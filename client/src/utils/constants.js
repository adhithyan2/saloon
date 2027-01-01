export const COLORS = {
  primary: '#C9920E',
  secondary: '#D4A017',
  accent: '#F59E0B',
  success: '#10B981',
  warning: '#F59E0B',
  danger: '#EF4444',
};

export const API_URL = import.meta.env.VITE_API_URL || '/api';

// Standalone single-salon app: the salon name is configuration, not code.
// Set VITE_SALON_NAME to the client's real salon name at deploy time.
export const SALON_NAME = import.meta.env.VITE_SALON_NAME || "Men's Salon";

export const QUEUE_STATUS = {
  WAITING: 'waiting',
  CALLED: 'called',
  IN_SERVICE: 'in_service',
  COMPLETED: 'completed',
  SKIPPED: 'skipped',
  CANCELLED: 'cancelled',
  NO_SHOW: 'no_show',
};
