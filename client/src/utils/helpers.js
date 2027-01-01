export const formatDate = (date) => {
  return new Date(date).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
};

export const formatTime = (date) => {
  return new Date(date).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const getTimeAgo = (date) => {
  const seconds = Math.floor((new Date() - new Date(date)) / 1000);
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
};

export const getInitials = (name) => {
  if (!name) return '?';
  return name.split(' ').map(n => n[0]).join('').toUpperCase().slice(0, 2);
};

// Phase 4: single paise -> ₹ formatter (money is integer paise server-side).
export const formatPaise = (paise) => {
  const n = Number(paise || 0) / 100;
  return `₹${n.toLocaleString('en-IN', { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 })}`;
};

export const classNames = (...classes) => {
  return classes.filter(Boolean).join(' ');
};

export const generateToken = (number) => {
  return `Q${String(number).padStart(3, '0')}`;
};

// Phase 3: display token with the salon's configured prefix (server sends
// tokenLabel; fall back to settings/queueSettings prefix, then T-).
export const tokenLabel = (entry, business) => {
  if (!entry) return '—';
  if (entry.tokenLabel) return entry.tokenLabel;
  const number = typeof entry === 'object' ? entry.tokenNumber : entry;
  if (number == null || number === '') return '—';
  const prefix = business?.settings?.tokenPrefix ?? business?.queueSettings?.tokenPrefix ?? 'T-';
  return `${prefix}${number}`;
};
