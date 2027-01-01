import { SALON_NAME } from './constants';

/**
 * Defensive normalisers for the public salon payload. The backend contract
 * is GET /api/salon -> { salon, services?, staff/barbers?, hours?,
 * reviews/recentReviews, liveQueue } but older shapes nested services /
 * staff / openingHours inside `salon`. Accept both.
 */
export function normalizeSalon(data) {
  const salon = data?.salon || data?.business || data || {};
  const services = (data?.services || salon.services || [])
    .filter((s) => s && s.isAvailable !== false);
  const barbers = (data?.barbers || data?.staff || salon.staff || salon.barbers || [])
    .filter((b) => b && b.isActive !== false);
  const reviews = data?.reviews || data?.recentReviews || salon.reviews || [];
  const hours = data?.hours || data?.openingHours || salon.openingHours || salon.hours || [];
  const live = data?.liveQueue || data?.queue || data?.live || {};
  const waiting = live.waiting ?? live.waitingCount ?? live.queueLength ?? 0;
  const nowServing = live.nowServingLabel
    || (live.currentToken != null ? `T-${live.currentToken}` : null)
    || live.nowServing || live.currentTokenLabel || null;
  const estimatedWait = live.estimatedWait ?? live.etaMinutes ?? live.estimatedWaitMinutes ?? null;
  return {
    salon,
    name: salon.name || SALON_NAME,
    services,
    barbers,
    reviews,
    hours,
    live: { waiting, nowServing, estimatedWait, isPaused: Boolean(live.isPaused ?? live.paused) },
    nextSlot: data?.nextSlot || live.nextSlot || null,
    rating: salon.rating
      || (reviews.length ? (reviews.reduce((s, r) => s + (r.rating || 0), 0) / reviews.length) : 0),
    reviewCount: salon.reviewCount || reviews.length,
  };
}

export const serviceId = (s) => String(s?._id || s?.id || s?.name || '');
export const barberId = (b) => String(b?._id || b?.id || b?.name || '');

export function formatClock(hhmm) {
  if (!hhmm) return '—';
  const [h, m] = String(hhmm).split(':').map(Number);
  if (Number.isNaN(h)) return String(hhmm);
  const period = h >= 12 ? 'PM' : 'AM';
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${hour}:${String(m || 0).padStart(2, '0')} ${period}`;
}

export const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
export const DAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
export const todayKey = () => DAYS[new Date().getDay() === 0 ? 6 : new Date().getDay() - 1];

/** Local (not UTC) YYYY-MM-DD so "today" is the customer's today. */
export function dateKey(offsetDays = 0) {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function nextDays(count = 7) {
  return Array.from({ length: count }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() + i);
    return {
      key: dateKey(i),
      dow: d.toLocaleDateString('en-IN', { weekday: 'short' }),
      dom: d.getDate(),
      month: d.toLocaleDateString('en-IN', { month: 'short' }),
      label: i === 0 ? 'Today' : i === 1 ? 'Tomorrow' : d.toLocaleDateString('en-IN', { weekday: 'short' }),
    };
  });
}

export const cleanPhone = (phone) => String(phone || '').replace(/\D/g, '').slice(-10);
export const isValidPhone = (phone) => cleanPhone(phone).length === 10;

/* ---------- last booking (so home can show "Track my token") ---------- */
const LAST_KEY = 'salon:lastBooking';

export function saveLastBooking(booking) {
  try {
    localStorage.setItem(LAST_KEY, JSON.stringify({ ...booking, savedAt: Date.now() }));
  } catch { /* private mode etc. — non-fatal */ }
}

export function loadLastBooking() {
  try {
    const raw = localStorage.getItem(LAST_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    // Tokens are same-day things; drop anything older than 18 hours.
    if (!parsed?.queueId || Date.now() - (parsed.savedAt || 0) > 18 * 60 * 60 * 1000) {
      localStorage.removeItem(LAST_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

export function clearLastBooking() {
  try { localStorage.removeItem(LAST_KEY); } catch { /* noop */ }
}

export function trackingPath(queueId, phone) {
  return `/track/${queueId}${phone ? `?phone=${encodeURIComponent(cleanPhone(phone))}` : ''}`;
}

export function absoluteTrackingUrl(queueId, phone, serverUrl) {
  if (serverUrl) {
    return serverUrl.startsWith('http') ? serverUrl : `${window.location.origin}${serverUrl}`;
  }
  return `${window.location.origin}${trackingPath(queueId, phone)}`;
}

/** Normalise a guest book/join response into one shape. */
export function normalizeGuestResult(data, fallback = {}) {
  const queue = data?.queue || {};
  const tracking = data?.tracking || {};
  const queueId = queue.id || queue._id || data?.queueId || data?.appointment?.queueId || null;
  const tokenLabel = queue.tokenLabel
    || tracking.tokenLabel
    || (queue.tokenNumber != null ? `T-${queue.tokenNumber}` : null)
    || data?.tokenLabel || '—';
  return {
    queueId,
    tokenLabel,
    aheadCount: tracking.aheadCount ?? data?.aheadCount ?? null,
    etaMinutes: tracking.etaMinutes ?? data?.etaMinutes ?? null,
    isNext: Boolean(tracking.isNext ?? data?.isNext),
    isCalled: Boolean(tracking.isCalled ?? data?.isCalled),
    isRegular: Boolean(data?.customer?.isRegular),
    visitCount: data?.customer?.visitCount ?? null,
    trackingUrl: data?.trackingUrl || null,
    appointment: data?.appointment || null,
    ...fallback,
  };
}

/* ---------- alerts: notification + vibrate + beep (all fail silently) ---------- */
export async function requestNotificationPermission() {
  try {
    if (!('Notification' in window)) return 'unsupported';
    if (Notification.permission === 'granted') return 'granted';
    if (Notification.permission === 'denied') return 'denied';
    return await Notification.requestPermission();
  } catch {
    return 'unsupported';
  }
}

export function notify(title, body) {
  try {
    if ('Notification' in window && Notification.permission === 'granted') {
      new Notification(title, { body, icon: '/favicon.svg', tag: 'salon-token' });
    }
  } catch { /* noop */ }
  try { navigator.vibrate?.([220, 120, 220, 120, 420]); } catch { /* noop */ }
  beep();
}

let audioCtx = null;
/** Short two-tone beep. Browsers only allow audio after a user gesture,
 *  so this silently does nothing until the page has been interacted with. */
export function beep() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audioCtx = audioCtx || new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    if (audioCtx.state !== 'running') return;
    [880, 1174].forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.frequency.value = freq;
      osc.type = 'sine';
      const start = audioCtx.currentTime + i * 0.18;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
      osc.connect(gain).connect(audioCtx.destination);
      osc.start(start);
      osc.stop(start + 0.18);
    });
  } catch { /* noop */ }
}

/** Prime audio on a user gesture (e.g. tapping "Track my token"). */
export function primeAudio() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audioCtx = audioCtx || new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
  } catch { /* noop */ }
}

/** sessionStorage key for the style-finder selfie (device-only until consented). */
export const FINDER_PHOTO_KEY = 'salonStyleFinderPhoto';
