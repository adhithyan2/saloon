/**
 * Haircut-styles catalogue.
 *
 * A curated, code-defined list of styles guests can pick while booking
 * (and the owner can pick for a walk-in). Each style is a plain data
 * object with a stable kebab-case `id`; bookings snapshot
 * { styleId, styleName, styleImage } at booking time, so editing this
 * list later never rewrites existing appointments/queue entries.
 *
 * Structured for future owner editing: when styles move into the
 * database / owner profile, these objects are the seed shape — keep
 * field names and value vocabularies stable:
 * - category:    'fade' | 'classic' | 'short' | 'beard'
 * - maintenance: 'low' | 'medium' | 'high'
 * - length:      'short' | 'medium'  (typical finished length on top)
 * - faceShapes:  face shapes the style is known to suit (style finder)
 * - beardFriendly: pairs well with / is a beard service
 * - vibe:        'sharp' | 'classic' | 'trendy' | 'natural' tags
 * - serviceHint: 'haircut' | 'beard' | 'combo' — which salon service
 *   this style maps to for price display / service inference. Matched
 *   against Business.services[].name by matchServiceForStyle() below.
 * - image:       client-served path, `/styles/<id>.jpg` by convention.
 */

const { rupeesToPaise } = require('../utils/money');

const STYLE_CATEGORIES = Object.freeze(['fade', 'classic', 'short', 'beard']);
const STYLE_MAINTENANCE_LEVELS = Object.freeze(['low', 'medium', 'high']);
const STYLE_LENGTHS = Object.freeze(['short', 'medium']);
const STYLE_SERVICE_HINTS = Object.freeze(['haircut', 'beard', 'combo']);

const HAIRCUT_STYLES = Object.freeze([
  {
    id: 'low-fade',
    name: 'Low Fade',
    description: 'A clean fade that starts low around the ears and neckline, keeping more length and weight on top. Sharp but subtle, and easy to grow out.',
    category: 'fade',
    hairTypes: ['straight', 'wavy', 'thick'],
    faceShapes: ['oval', 'square', 'diamond', 'oblong'],
    beardFriendly: true,
    vibe: ['sharp', 'classic'],
    length: 'medium',
    maintenance: 'medium',
    durationMin: 30,
    serviceHint: 'haircut',
    image: '/styles/low-fade.jpg',
    alt: 'Man with a low fade haircut, faded low around the ears with longer hair on top',
  },
  {
    id: 'mid-fade',
    name: 'Mid Fade',
    description: 'The fade starts midway up the sides for a balanced, modern look that suits most face shapes. The most versatile of the fades.',
    category: 'fade',
    hairTypes: ['straight', 'wavy', 'curly', 'thick'],
    faceShapes: ['oval', 'round', 'square', 'heart', 'diamond', 'oblong'],
    beardFriendly: true,
    vibe: ['sharp', 'trendy'],
    length: 'medium',
    maintenance: 'medium',
    durationMin: 30,
    serviceHint: 'haircut',
    image: '/styles/mid-fade.jpg',
    alt: 'Man with a mid fade haircut, faded midway up the sides with textured hair on top',
  },
  {
    id: 'high-fade',
    name: 'High Fade',
    description: 'A bold fade taken high up the sides with a strong contrast against the top. Clean, sharp and low-fuss between visits.',
    category: 'fade',
    hairTypes: ['straight', 'wavy', 'thick'],
    faceShapes: ['oval', 'square', 'heart'],
    beardFriendly: true,
    vibe: ['sharp', 'trendy'],
    length: 'short',
    maintenance: 'high',
    durationMin: 30,
    serviceHint: 'haircut',
    image: '/styles/high-fade.jpg',
    alt: 'Man with a high fade haircut, faded high up the sides with short hair on top',
  },
  {
    id: 'french-crop',
    name: 'French Crop',
    description: 'Short back and sides with a blunt, forward fringe on top. Neat, modern and very easy to style each morning.',
    category: 'short',
    hairTypes: ['straight', 'wavy', 'thick'],
    faceShapes: ['oval', 'round', 'square', 'heart'],
    beardFriendly: true,
    vibe: ['trendy', 'natural'],
    length: 'short',
    maintenance: 'low',
    durationMin: 30,
    serviceHint: 'haircut',
    image: '/styles/french-crop.jpg',
    alt: 'Man with a french crop haircut, short sides and a blunt fringe brushed forward',
  },
  {
    id: 'pompadour',
    name: 'Pompadour',
    description: 'Volume swept up and back from the forehead with tapered or faded sides. A classic statement style that needs a little daily styling.',
    category: 'classic',
    hairTypes: ['straight', 'wavy', 'thick'],
    faceShapes: ['oval', 'square', 'diamond', 'oblong'],
    beardFriendly: true,
    vibe: ['classic', 'sharp'],
    length: 'medium',
    maintenance: 'high',
    durationMin: 40,
    serviceHint: 'haircut',
    image: '/styles/pompadour.jpg',
    alt: 'Man with a pompadour haircut, hair swept up and back with volume on top',
  },
  {
    id: 'quiff',
    name: 'Quiff',
    description: 'Hair lifted up at the front and brushed back, with shorter sides. Relaxed and textured, or neat and polished — your call.',
    category: 'classic',
    hairTypes: ['straight', 'wavy', 'thick'],
    faceShapes: ['oval', 'round', 'heart', 'diamond'],
    beardFriendly: true,
    vibe: ['classic', 'trendy'],
    length: 'medium',
    maintenance: 'medium',
    durationMin: 35,
    serviceHint: 'haircut',
    image: '/styles/quiff.jpg',
    alt: 'Man with a quiff haircut, hair lifted at the front and brushed back',
  },
  {
    id: 'buzz-cut',
    name: 'Buzz Cut',
    description: 'One short, even length all over, clipped close with clean edges. The lowest-maintenance cut there is.',
    category: 'short',
    hairTypes: ['straight', 'wavy', 'curly', 'thick', 'thin'],
    faceShapes: ['oval', 'square', 'diamond'],
    beardFriendly: true,
    vibe: ['natural', 'sharp'],
    length: 'short',
    maintenance: 'low',
    durationMin: 20,
    serviceHint: 'haircut',
    image: '/styles/buzz-cut.jpg',
    alt: 'Man with a buzz cut, hair clipped short and even all over',
  },
  {
    id: 'side-part',
    name: 'Side Part',
    description: 'A timeless parted style with tapered sides and a combed-over top. Smart for work and easy to keep tidy.',
    category: 'classic',
    hairTypes: ['straight', 'wavy', 'thin'],
    faceShapes: ['oval', 'square', 'heart', 'oblong'],
    beardFriendly: false,
    vibe: ['classic'],
    length: 'medium',
    maintenance: 'medium',
    durationMin: 30,
    serviceHint: 'haircut',
    image: '/styles/side-part.jpg',
    alt: 'Man with a side part haircut, hair parted at the side and combed over',
  },
  {
    id: 'textured-fringe',
    name: 'Textured Fringe',
    description: 'A choppy, textured fringe worn forward over a fade or taper. Casual, youthful and forgiving as it grows.',
    category: 'short',
    hairTypes: ['straight', 'wavy', 'thick'],
    faceShapes: ['oval', 'round', 'heart', 'diamond'],
    beardFriendly: false,
    vibe: ['trendy', 'natural'],
    length: 'short',
    maintenance: 'low',
    durationMin: 30,
    serviceHint: 'haircut',
    image: '/styles/textured-fringe.jpg',
    alt: 'Man with a textured fringe haircut, choppy fringe worn forward over faded sides',
  },
  {
    id: 'beard-trim',
    name: 'Beard Trim',
    description: 'Beard shaped, lined up and trimmed to an even length, with the neckline and cheeks cleaned up. Pairs with any haircut.',
    category: 'beard',
    hairTypes: ['straight', 'wavy', 'curly', 'thick'],
    faceShapes: ['oval', 'round', 'square', 'heart', 'diamond', 'oblong'],
    beardFriendly: true,
    vibe: ['classic', 'natural', 'sharp'],
    length: 'short',
    maintenance: 'low',
    durationMin: 20,
    serviceHint: 'beard',
    image: '/styles/beard-trim.jpg',
    alt: 'Man with a neatly trimmed and shaped beard with clean cheek and neck lines',
  },
].map((style) => Object.freeze({
  ...style,
  hairTypes: Object.freeze([...style.hairTypes]),
  faceShapes: Object.freeze([...style.faceShapes]),
  vibe: Object.freeze([...style.vibe]),
})));

const STYLES_BY_ID = new Map(HAIRCUT_STYLES.map((style) => [style.id, style]));

/** Catalogue lookup by id (trimmed, case-insensitive). Null when unknown. */
function getStyleById(styleId) {
  if (typeof styleId !== 'string') return null;
  return STYLES_BY_ID.get(styleId.trim().toLowerCase()) || null;
}

/**
 * Validate the optional styleId on a booking/walk-in body.
 * Returns { style } (null when no style was sent) or { error }.
 * `style_id` is accepted as an alias; empty/null means "no style".
 */
function resolveStyleInput(body = {}) {
  const raw = body.styleId !== undefined ? body.styleId : body.style_id;
  if (raw === undefined || raw === null || (typeof raw === 'string' && raw.trim() === '')) {
    return { style: null };
  }
  const style = getStyleById(raw);
  if (!style) return { error: 'Selected haircut style is not available' };
  return { style };
}

/** Snapshot fields copied onto Appointment/Queue at booking time. */
function styleSnapshot(style) {
  if (!style) return {};
  return { styleId: style.id, styleName: style.name, styleImage: style.image };
}

/**
 * Public { id, name, image } view of a snapshot, or null when the
 * entry/appointment carries no style. Queue snapshot wins; the linked
 * appointment is the fallback (legacy entries created before styles).
 */
function styleView(entry, appointment = null) {
  const source = entry?.styleId ? entry : (appointment?.styleId ? appointment : null);
  if (!source) return null;
  const known = getStyleById(source.styleId);
  return {
    id: source.styleId,
    name: source.styleName || known?.name || '',
    image: source.styleImage || known?.image || '',
  };
}


// --- Customer photo (style finder, explicit consent only) -----------------

const CUSTOMER_PHOTO_URL_RE = /^(?:\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*|https:\/\/[^\s]+\/uploads\/[A-Za-z0-9][A-Za-z0-9._-]*)$/;

/**
 * Resolve the optional customer selfie shared with the salon.
 * The photo URL is stored ONLY when the guest explicitly consented
 * (shareCustomerPhoto / customerPhotoConsent === true); without
 * consent any sent URL is ignored, so a photo the guest kept private
 * can never be persisted. Only our own upload URLs are accepted —
 * arbitrary external URLs are rejected.
 * Returns { customerPhotoUrl } ('' when none) or { error }.
 */
function resolveCustomerPhotoInput(body = {}) {
  const consent = body.shareCustomerPhoto === true || body.customerPhotoConsent === true;
  const raw = body.customerPhotoUrl ?? body.customerPhoto ?? '';
  if (!consent || raw === null || raw === undefined || String(raw).trim() === '') {
    return { customerPhotoUrl: '' };
  }
  const url = String(raw).trim();
  if (url.length > 500 || !CUSTOMER_PHOTO_URL_RE.test(url)) {
    return { error: 'Customer photo could not be accepted. Please upload it again.' };
  }
  return { customerPhotoUrl: url };
}

/** Public customer-photo URL from queue/appointment snapshot, or ''. */
function customerPhotoView(entry, appointment = null) {
  return entry?.customerPhotoUrl || appointment?.customerPhotoUrl || '';
}

// --- Salon-service matching (price display + service inference) -----------

function serviceNameFlags(service) {
  const name = String(service?.name || '').trim().toLowerCase();
  const beard = name.includes('beard');
  const haircut = name.includes('haircut') || name.includes('hair cut') || /\bcut\b/.test(name);
  const combo = name.includes('combo') || (beard && haircut);
  return { name, beard, haircut, combo };
}

function serviceMatchesHint(service, hint) {
  const flags = serviceNameFlags(service);
  if (hint === 'combo') return flags.combo;
  // Pure services only: a beard style must not map to (and price as) a
  // haircut+beard combo, and a haircut style must not map to one either.
  if (hint === 'beard') return flags.beard && !flags.haircut;
  if (hint === 'haircut') return flags.haircut && !flags.beard;
  return false;
}

/**
 * The salon service a style maps to, by serviceHint against service
 * names (e.g. beard-trim -> "Beard Trim", low-fade -> "Haircut",
 * combo -> "Haircut + Beard"). Unavailable services never match.
 * Among candidates the plainest name wins ("Haircut" over
 * "Haircut Premium"). Null when nothing maps.
 */
function matchServiceForStyle(style, services = []) {
  if (!style) return null;
  const candidates = (services || []).filter(
    (service) => service && service.isAvailable !== false && serviceMatchesHint(service, style.serviceHint)
  );
  if (candidates.length === 0) return null;
  return [...candidates].sort(
    (a, b) => String(a.name).trim().length - String(b.name).trim().length
      || String(a.name).localeCompare(String(b.name))
  )[0];
}

/**
 * Catalogue style enriched with its matched salon service + price.
 * With no salon / no matching service, service fields are null and
 * price is null — the gallery still renders.
 */
function enrichStyle(style, services = []) {
  const service = matchServiceForStyle(style, services);
  const price = service && Number.isFinite(Number(service.price)) ? Number(service.price) : null;
  return {
    ...style,
    hairTypes: [...style.hairTypes],
    faceShapes: [...(style.faceShapes || [])],
    vibe: [...(style.vibe || [])],
    service: service ? {
      id: service._id,
      _id: service._id,
      name: service.name,
      price,
      pricePaise: price === null ? null : rupeesToPaise(price),
      duration: Number(service.duration) || null,
    } : null,
    serviceId: service?._id || null,
    serviceName: service?.name || null,
    price,
    pricePaise: price === null ? null : rupeesToPaise(price),
  };
}

module.exports = {
  HAIRCUT_STYLES,
  STYLE_CATEGORIES,
  STYLE_MAINTENANCE_LEVELS,
  STYLE_LENGTHS,
  STYLE_SERVICE_HINTS,
  getStyleById,
  resolveStyleInput,
  styleSnapshot,
  styleView,
  resolveCustomerPhotoInput,
  customerPhotoView,
  matchServiceForStyle,
  enrichStyle,
};
