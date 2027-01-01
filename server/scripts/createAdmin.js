require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../models/User');

async function createAdmin() {
  const name = process.argv[2] || process.env.ADMIN_NAME || 'Admin';
  const email = process.argv[3] || process.env.ADMIN_EMAIL;
  const password = process.argv[4] || process.env.ADMIN_PASSWORD;

  // Phase 0: no hardcoded default credentials. Supply explicitly:
  //   node scripts/createAdmin.js "Name" admin@example.com 'a-strong-password'
  // or ADMIN_NAME / ADMIN_EMAIL / ADMIN_PASSWORD environment variables.
  if (!email || !password) {
    console.error('Usage: node scripts/createAdmin.js "Name" <email> <password>  (or set ADMIN_EMAIL / ADMIN_PASSWORD)');
    process.exit(1);
  }
  if (String(password).length < 12) {
    console.error('Admin password must be at least 12 characters.');
    process.exit(1);
  }

  if (!process.env.MONGODB_URI || process.env.MONGODB_URI.includes('<username>')) {
    console.error('MONGODB_URI not configured in server/.env');
    process.exit(1);
  }

  try {
    await mongoose.connect(process.env.MONGODB_URI);
    const existing = await User.findOne({ email });
    if (existing) {
      existing.role = 'admin';
      existing.isActive = true;
      await existing.save();
      console.log(`Admin role set on existing user: ${email}`);
    } else {
      await User.create({ name, email, password, role: 'admin', isActive: true });
      console.log(`Admin created: ${email}`);
    }
    process.exit(0);
  } catch (error) {
    console.error(error.message);
    process.exit(1);
  }
}

createAdmin();
