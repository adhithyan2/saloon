/**
 * Phase 1 salon seed — PLACEHOLDER data only.
 *
 * Creates (or tops up) one placeholder men's-salon business with sample
 * services, barber staff subdocuments and opening hours, so the salon
 * flows can be exercised before the real client's details are known.
 * Every name is prefixed PLACEHOLDER and prices are 0 — replace them with
 * the client's real services/prices/barbers before launch. This script
 * never overwrites existing services/staff (idempotent: re-running only
 * adds what is missing, matched by name).
 *
 * Usage:
 *   SEED_OWNER_EMAIL=owner@example.com node scripts/seed-salon.js
 *   SEED_OWNER_EMAIL=... node scripts/seed-salon.js --allow-production
 *
 * Refuses to run when NODE_ENV=production unless --allow-production.
 * The owner user must already exist (register via the app first); this
 * script never creates accounts or passwords.
 */
const PLACEHOLDER = {
  businessName: 'PLACEHOLDER Mens Salon',
  category: 'salon',
  subcategory: 'mens-salon',
  description: 'PLACEHOLDER — replace with the real salon description.',
  services: [
    { name: 'PLACEHOLDER Haircut', duration: 30, price: 0, description: 'Placeholder service — set the real price.' },
    { name: 'PLACEHOLDER Beard Trim', duration: 20, price: 0, description: 'Placeholder service — set the real price.' },
    { name: 'PLACEHOLDER Haircut + Beard', duration: 45, price: 0, description: 'Placeholder service — set the real price.' },
  ],
  staff: [
    { name: 'PLACEHOLDER Barber 1', role: 'Barber' },
    { name: 'PLACEHOLDER Barber 2', role: 'Barber' },
  ],
  openingHours: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
    .map((day) => ({ day, open: '09:00', close: '21:00', closed: day === 'sunday' })),
  settings: { timezone: 'Asia/Kolkata', taxPercent: 0, invoicePrefix: 'INV-', tokenPrefix: 'T-' },
};

/** Pure plan: what would be added to an existing business doc (or null). */
function planSeed(existingBusiness) {
  if (!existingBusiness) {
    return { create: true, addServices: PLACEHOLDER.services, addStaff: PLACEHOLDER.staff };
  }
  const haveServices = new Set((existingBusiness.services || []).map((s) => String(s.name).trim().toLowerCase()));
  const haveStaff = new Set((existingBusiness.staff || []).map((s) => String(s.name).trim().toLowerCase()));
  return {
    create: false,
    addServices: PLACEHOLDER.services.filter((s) => !haveServices.has(s.name.toLowerCase())),
    addStaff: PLACEHOLDER.staff.filter((s) => !haveStaff.has(s.name.toLowerCase())),
  };
}

function assertEnvironmentAllowed(env = process.env, argv = process.argv) {
  if (env.NODE_ENV === 'production' && !argv.includes('--allow-production')) {
    throw new Error('Refusing to seed placeholder data in production. Pass --allow-production if this is really intended.');
  }
}

async function applySeed({ Business, owner }) {
  let business = await Business.findOne({ owner: owner._id, name: PLACEHOLDER.businessName });
  const plan = planSeed(business);
  if (plan.create) {
    business = await Business.create({
      owner: owner._id,
      name: PLACEHOLDER.businessName,
      category: PLACEHOLDER.category,
      subcategory: PLACEHOLDER.subcategory,
      description: PLACEHOLDER.description,
      services: plan.addServices,
      openingHours: PLACEHOLDER.openingHours,
      timeSlots: { open: '09:00', close: '21:00', interval: 30 },
      settings: PLACEHOLDER.settings,
      approvalStatus: 'pending',
    });
  }
  // Staff reference service subdocument ids, so add them after services exist.
  let changed = plan.create;
  if (!plan.create && plan.addServices.length) {
    business.services.push(...plan.addServices);
    changed = true;
  }
  const serviceIds = (business.services || []).map((s) => s._id);
  const existingStaffNames = new Set((business.staff || []).map((s) => String(s.name).trim().toLowerCase()));
  for (const member of PLACEHOLDER.staff) {
    if (!existingStaffNames.has(member.name.toLowerCase())) {
      business.staff.push({ ...member, services: serviceIds });
      changed = true;
    }
  }
  if (changed && typeof business.save === 'function') await business.save();
  return { business, plan, changed };
}

async function main() {
  assertEnvironmentAllowed();
  const email = process.env.SEED_OWNER_EMAIL;
  if (!email) { console.error('Set SEED_OWNER_EMAIL to an existing business-owner account email.'); process.exit(1); }
  require('dotenv').config();
  const mongoose = require('mongoose');
  const Business = require('../models/Business');
  const User = require('../models/User');
  if (!process.env.MONGODB_URI) { console.error('MONGODB_URI not configured in server/.env'); process.exit(1); }
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    const owner = await User.findOne({ email: email.toLowerCase() });
    if (!owner) { console.error(`No user with email ${email}. Register the owner account first.`); process.exit(1); }
    const { business, plan, changed } = await applySeed({ Business, owner });
    console.log(changed
      ? `Seeded placeholder salon ${business._id} (created=${plan.create}, +${plan.addServices.length} services). Replace PLACEHOLDER data with real client details.`
      : `Placeholder salon ${business._id} already seeded; nothing added (idempotent).`);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}

module.exports = { PLACEHOLDER, planSeed, applySeed, assertEnvironmentAllowed };
