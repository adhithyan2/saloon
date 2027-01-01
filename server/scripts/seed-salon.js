/**
 * Standalone salon setup — one command, idempotent.
 *
 * Creates the owner account (role 'owner') and the single salon profile
 * with placeholder services/barbers, active immediately (no approval
 * step). Re-running only tops up missing placeholder services/barbers
 * and never overwrites edits or resets the owner password.
 *
 * Usage (server/.env must have MONGODB_URI):
 *   OWNER_EMAIL=owner@example.com OWNER_PASSWORD='a-strong-password' npm run setup
 * Optional: OWNER_NAME, SALON_NAME (defaults to "Men's Salon" placeholder).
 *
 * The password is read from the environment and never printed.
 * Refuses to run in production unless --allow-production is passed
 * (first production setup is exactly that case — pass it deliberately).
 */
const PLACEHOLDER = {
  salonName: "Men's Salon",
  description: 'Placeholder description — replace with the real salon details.',
  services: [
    { name: 'Haircut', duration: 30, price: 0, description: 'Placeholder price — set the real price.' },
    { name: 'Beard Trim', duration: 20, price: 0, description: 'Placeholder price — set the real price.' },
    { name: 'Haircut + Beard', duration: 45, price: 0, description: 'Placeholder price — set the real price.' },
  ],
  staff: [
    { name: 'Barber 1', role: 'Barber' },
    { name: 'Barber 2', role: 'Barber' },
  ],
  openingHours: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday']
    .map((day) => ({ day, open: '09:00', close: '21:00', closed: day === 'sunday' })),
  settings: { timezone: 'Asia/Kolkata', taxPercent: 0, invoicePrefix: 'INV-', tokenPrefix: 'T-' },
};

/** Pure plan: what would be added to an existing salon doc (or null). */
function planSeed(existingSalon) {
  if (!existingSalon) {
    return { create: true, addServices: PLACEHOLDER.services, addStaff: PLACEHOLDER.staff };
  }
  const haveServices = new Set((existingSalon.services || []).map((s) => String(s.name).trim().toLowerCase()));
  const haveStaff = new Set((existingSalon.staff || []).map((s) => String(s.name).trim().toLowerCase()));
  return {
    create: false,
    addServices: PLACEHOLDER.services.filter((s) => !haveServices.has(s.name.toLowerCase())),
    addStaff: PLACEHOLDER.staff.filter((s) => !haveStaff.has(s.name.toLowerCase())),
  };
}

function assertEnvironmentAllowed(env = process.env, argv = process.argv) {
  if (env.NODE_ENV === 'production' && !argv.includes('--allow-production')) {
    throw new Error('Refusing to run setup in production without --allow-production. Pass it deliberately for first production setup.');
  }
}

async function ensureOwner({ User, env }) {
  const email = String(env.OWNER_EMAIL || env.SEED_OWNER_EMAIL || '').trim().toLowerCase();
  if (!email) throw new Error('Set OWNER_EMAIL to the salon owner email.');
  let owner = await User.findOne({ email });
  if (owner) {
    let changed = false;
    if (owner.role !== 'owner') { owner.role = 'owner'; changed = true; }
    if (owner.isActive === false) { owner.isActive = true; changed = true; }
    if (changed && typeof owner.save === 'function') await owner.save();
    return { owner, created: false };
  }
  const password = env.OWNER_PASSWORD || '';
  if (String(password).length < 8) {
    throw new Error('Set OWNER_PASSWORD (at least 8 characters) to create the owner account.');
  }
  owner = await User.create({
    name: env.OWNER_NAME || 'Salon Owner',
    email,
    password,
    role: 'owner',
    isActive: true,
  });
  return { owner, created: true };
}

async function applySeed({ Business, owner, salonName }) {
  // Single salon: reuse the existing salon document if one exists,
  // whoever created it, so setup can never create a second salon.
  let salon = await Business.findOne({});
  const plan = planSeed(salon);
  if (plan.create) {
    salon = await Business.create({
      owner: owner._id,
      name: salonName || PLACEHOLDER.salonName,
      description: PLACEHOLDER.description,
      services: plan.addServices,
      openingHours: PLACEHOLDER.openingHours,
      timeSlots: { open: '09:00', close: '21:00', interval: 30 },
      settings: PLACEHOLDER.settings,
      isActive: true,
      businessStatus: 'active',
    });
  }
  let changed = plan.create;
  if (!plan.create && plan.addServices.length) {
    salon.services.push(...plan.addServices);
    changed = true;
  }
  const serviceIds = (salon.services || []).map((s) => s._id);
  const existingStaffNames = new Set((salon.staff || []).map((s) => String(s.name).trim().toLowerCase()));
  for (const member of PLACEHOLDER.staff) {
    if (!existingStaffNames.has(member.name.toLowerCase())) {
      salon.staff.push({ ...member, services: serviceIds });
      changed = true;
    }
  }
  if (changed && typeof salon.save === 'function') await salon.save();
  return { salon, business: salon, plan, changed };
}

async function main() {
  assertEnvironmentAllowed();
  require('dotenv').config();
  const mongoose = require('mongoose');
  const Business = require('../models/Business');
  const User = require('../models/User');
  if (!process.env.MONGODB_URI) { console.error('MONGODB_URI not configured in server/.env'); process.exit(1); }
  await mongoose.connect(process.env.MONGODB_URI);
  try {
    const { owner, created } = await ensureOwner({ User, env: process.env });
    const { salon, plan, changed } = await applySeed({
      Business,
      owner,
      salonName: process.env.SALON_NAME,
    });
    console.log(`Owner ${created ? 'created' : 'already exists'}: ${owner.email}`);
    console.log(changed
      ? `Salon ready: "${salon.name}" (created=${plan.create}, +${plan.addServices.length} placeholder services). Set real prices/barbers/hours in the owner profile.`
      : `Salon "${salon.name}" already set up; nothing added (idempotent).`);
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((err) => { console.error(err.message); process.exit(1); });
}

module.exports = { PLACEHOLDER, planSeed, applySeed, ensureOwner, assertEnvironmentAllowed };
