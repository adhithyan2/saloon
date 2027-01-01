/**
 * Standalone single-salon resolver.
 *
 * This app serves exactly one men's salon. The salon profile is stored in
 * the internal `Business` model (kept for data-model stability — see
 * README), but there is only ever one active salon document and clients
 * never choose a business: booking, queue, slots and the public profile
 * all resolve the salon here, server-side.
 */
const Business = require('../models/Business');

const SETUP_MESSAGE = 'Salon is not set up yet. Run the setup script (npm run setup) to create the owner account and salon profile.';

class SalonNotSetupError extends Error {
  constructor() {
    super(SETUP_MESSAGE);
    this.statusCode = 503;
    this.code = 'SALON_NOT_SETUP';
  }
}

/**
 * Returns the single salon document, or null when setup has not run yet.
 * `select` optionally narrows fields (Mongoose select string).
 */
async function getSalon(select) {
  let query = Business.findOne({ isActive: { $ne: false } });
  // Tolerate test doubles that return a promise instead of a query.
  if (query && typeof query.sort === 'function') query = query.sort({ createdAt: 1 });
  if (select && query && typeof query.select === 'function') query = query.select(select);
  const salon = await query;
  return salon || null;
}

/** Like getSalon, but throws a 503 setup error instead of returning null. */
async function requireSalon(select) {
  const salon = await getSalon(select);
  if (!salon) throw new SalonNotSetupError();
  return salon;
}

/** Sends the standard 503 setup response. Returns true when handled. */
function sendSetupRequired(res) {
  res.status(503).json({ message: SETUP_MESSAGE, code: 'SALON_NOT_SETUP' });
  return true;
}

module.exports = { getSalon, requireSalon, sendSetupRequired, SalonNotSetupError, SETUP_MESSAGE };
