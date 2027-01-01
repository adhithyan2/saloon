// Phase 0: load env before requiring anything that reads process.env, and
// pin the process timezone so server-local time can never disagree with IST
// business logic (helpers remain the single source of truth).
process.env.TZ = process.env.TZ || 'Asia/Kolkata';
require('dotenv').config();

const { corsOrigins, isOriginAllowed, salonMode, storageDriver, productionEnvProblems } = require('./config/env');
const problems = productionEnvProblems();
if (problems.length > 0) {
  console.error(`FATAL: production configuration problems:
 - ${problems.join('\n - ')}`);
  process.exit(1);
}

const express = require('express');
const http = require('http');
const path = require('path');
const compression = require('compression');
const helmet = require('helmet');
const { Server } = require('socket.io');
const cors = require('cors');
const connectDB = require('./config/db');
const errorHandler = require('./middleware/errorHandler');
const { requestLogger } = require('./middleware/requestLogger');
const setupSocket = require('./socket/queueHandler');
const { startReminderScheduler } = require('./services/reminderService');
const { UPLOADS_DIR, PUBLIC_UPLOADS_PATH } = require('./services/storageService');

const app = express();
const server = http.createServer(app);

// Phase 7: explicit CORS allowlist (CLIENT_URL, comma-separated).
// Production never reflects arbitrary origins.
const CLIENT_URL = corsOrigins();

const io = new Server(server, {
  cors: {
    origin: CLIENT_URL,
    methods: ['GET', 'POST'],
  },
});

app.use(cors({
  origin: (origin, cb) => cb(null, isOriginAllowed(origin)),
  credentials: true,
}));
app.use(helmet({
  // The SPA + uploaded images are served same-origin in production; keep
  // CSP permissive enough for the existing client while retaining the
  // other security headers (nosniff, frameguard, etc.).
  contentSecurityPolicy: false,
  crossOriginResourcePolicy: { policy: 'cross-origin' },
}));
app.use(compression());
app.use(requestLogger);
app.use(express.json({ limit: '1mb' }));

app.use(PUBLIC_UPLOADS_PATH, express.static(UPLOADS_DIR));

app.use('/api/customer', require('./routes/customer'));
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/appointments', require('./routes/appointments'));
app.use('/api/queue', require('./routes/queue'));
app.use('/api/business', require('./routes/business'));
app.use('/api/staff', require('./routes/staff'));
app.use('/api/admin', require('./routes/admin'));
app.use('/api/smart-arrival', require('./routes/smartArrival'));
app.use('/api/maps', require('./routes/maps'));
app.use('/api/uploads', require('./routes/uploads'));

// Phase 7: enriched health — DB state without leaking the URI.
// 503 in production when the DB is down so uptime monitors alert.
app.get('/api/health', (req, res) => {
  const mongoose = require('mongoose');
  const states = ['disconnected', 'connected', 'connecting', 'disconnecting'];
  const db = states[mongoose.connection.readyState] || 'unknown';
  const healthy = db === 'connected' || process.env.NODE_ENV !== 'production';
  res.status(healthy ? 200 : 503).json({
    status: healthy ? 'ok' : 'degraded',
    db,
    salonMode: salonMode(),
    storage: storageDriver(),
    uptimeSec: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
  });
});

if (process.env.NODE_ENV === 'production') {
  const clientDist = path.join(__dirname, '..', 'client', 'dist');
  app.use(express.static(clientDist));
  app.get('/{*splat}', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) {
      return next();
    }
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

app.use(errorHandler);

setupSocket(io);

module.exports = { io, app, server };

const PORT = process.env.PORT || 5000;

connectDB().then(async () => {
  try {
    // Only migrate when actually connected; otherwise Mongoose buffers the
    // update for ~10s and delays listen() (found in Phase 0 boot check).
    const mongoose = require('mongoose');
    if (mongoose.connection.readyState !== 1) throw new Error('database not connected');
    const Business = require('./models/Business');
    const res = await Business.updateMany(
      { approvalStatus: { $exists: false } },
      { $set: { approvalStatus: 'approved' } }
    );
    if (res.modifiedCount > 0) {
      console.log(`Migration: approved ${res.modifiedCount} legacy business(es)`);
    }
  } catch (err) {
    console.warn('Migration skipped:', err.message);
  }
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
  });
  startReminderScheduler();
});
