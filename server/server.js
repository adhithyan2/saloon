// Phase 0: load env before requiring anything that reads process.env, and
// pin the process timezone so server-local time can never disagree with IST
// business logic (helpers remain the single source of truth).
process.env.TZ = process.env.TZ || 'Asia/Kolkata';
require('dotenv').config();

const { corsOrigins, isOriginAllowed, storageDriver, productionEnvProblems } = require('./config/env');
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

// Guest-booking surface: public salon + guest book/track, owner-only
// auth/dashboard. There are no customer or staff login routes.
app.use('/api/notifications', require('./routes/notifications'));
app.use('/api/auth', require('./routes/auth'));
app.use('/api/guest', require('./routes/guest'));
app.use('/api/owner', require('./routes/owner'));
app.use('/api/salon', require('./routes/salon'));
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

connectDB().then(() => {
  server.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
  });
  startReminderScheduler();
});
