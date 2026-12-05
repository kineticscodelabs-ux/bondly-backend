const express = require('express');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');

// Load .env automatically using Node's built-in loader
try {
  process.loadEnvFile(path.join(__dirname, '.env'));
} catch {
  // .env is optional
}
const cors = require('cors');
const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');

const db = require('./db');
const { JWT_SECRET } = require('./middleware/auth');
const { uploadDir } = require('./middleware/upload');
const { securityHeaders, createRateLimiter } = require('./middleware/security');

const authRoutes = require('./routes/auth');
const { router: messagingAuthRoutes } = require('./routes/messagingAuth');
const userRoutes = require('./routes/users');
const postRoutes = require('./routes/posts');
const storyRoutes = require('./routes/stories');
const messageRoutes = require('./routes/messages');
const notificationRoutes = require('./routes/notifications');
const integrationRoutes = require('./routes/integrations');
const { router: settingsRoutes } = require('./routes/settings');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
const server = http.createServer(app);
const allowedOrigins = (process.env.FRONTEND_URL || '')
  .split(',')
  .map((s) => s.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const corsOrigin = allowedOrigins.length > 0
  ? (origin, cb) => {
      if (!origin || allowedOrigins.includes(origin.replace(/\/+$/, ''))) {
        return cb(null, true);
      }
      return cb(new Error('Not allowed by CORS'));
    }
  : '*';

const io = new Server(server, {
  cors: {
    origin: corsOrigin,
    methods: ['GET', 'POST', 'PUT', 'DELETE']
  }
});

// Map<userId, Set<socketId>>
const onlineUsers = new Map();
app.set('io', io);
app.set('onlineUsers', onlineUsers);

app.use(securityHeaders);
app.use(cors({ origin: corsOrigin }));
app.use(express.json({ limit: '2mb' }));
app.use('/uploads', express.static(uploadDir));

const apiLimiter = createRateLimiter({
  windowMs: 60 * 1000,
  max: 120,
  message: 'Too many requests. Please wait a minute.'
});
const authLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 25,
  message: 'Too many authentication attempts. Please try again later.'
});

app.use('/api', apiLimiter);
app.use('/api/auth/login', authLimiter);
app.use('/api/auth/signup', authLimiter);
app.use('/api/auth/messaging/otp', authLimiter);
app.use('/api/auth/messaging/login', authLimiter);
app.use('/api/auth/messaging/signup', authLimiter);
app.use('/api/auth/messaging/2fa/verify', authLimiter);
app.use('/api/auth/messaging/recovery', authLimiter);
app.use('/api/auth/whatsapp/otp', authLimiter);
app.use('/api/auth/telegram/otp', authLimiter);

app.use('/api/auth', authRoutes);
app.use('/api/auth/messaging', messagingAuthRoutes);
app.use('/api/auth', messagingAuthRoutes);
app.use('/api/users', userRoutes);
app.use('/api/posts', postRoutes);
app.use('/api/stories', storyRoutes);
app.use('/api/messages', messageRoutes);
app.use('/api/notifications', notificationRoutes);
app.use('/api/integrations', integrationRoutes);
app.use('/api/settings', settingsRoutes);

app.get('/', (req, res) => {
  res.json({
    service: 'Bondly Backend API',
    status: 'ok',
    health: '/api/health',
    time: Date.now()
  });
});

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', time: Date.now() });
});

// Serve built React frontend if available
const clientDist = path.join(__dirname, '..', 'client', 'dist');
if (fs.existsSync(clientDist)) {
  app.use(express.static(clientDist));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api') || req.path.startsWith('/uploads')) return next();
    res.sendFile(path.join(clientDist, 'index.html'));
  });
}

// Socket.IO auth middleware
io.use((socket, next) => {
  const token = socket.handshake.auth?.token;
  if (!token) return next(new Error('Unauthorized'));
  try {
    const payload = jwt.verify(token, JWT_SECRET);
    socket.userId = payload.userId;
    next();
  } catch {
    next(new Error('Unauthorized'));
  }
});

function emitToUser(userId, event, data) {
  const sockets = onlineUsers.get(userId);
  if (!sockets) return;
  for (const sid of sockets) {
    io.to(sid).emit(event, data);
  }
}

io.on('connection', (socket) => {
  const userId = socket.userId;
  if (!onlineUsers.has(userId)) {
    onlineUsers.set(userId, new Set());
  }
  onlineUsers.get(userId).add(socket.id);

  io.emit('presence:update', Array.from(onlineUsers.keys()));

  socket.on('typing:start', ({ to }) => {
    emitToUser(to, 'typing:start', { from: userId });
  });

  socket.on('typing:stop', ({ to }) => {
    emitToUser(to, 'typing:stop', { from: userId });
  });

  // WebRTC Voice & Video Call Signaling
  socket.on('call:offer', ({ to, offer, callType, caller }) => {
    emitToUser(to, 'call:incoming', {
      from: userId,
      offer,
      callType, // 'video' | 'audio'
      caller
    });
  });

  socket.on('call:answer', ({ to, answer }) => {
    emitToUser(to, 'call:answered', { from: userId, answer });
  });

  socket.on('call:ice-candidate', ({ to, candidate }) => {
    emitToUser(to, 'call:ice-candidate', { from: userId, candidate });
  });

  socket.on('call:reject', ({ to }) => {
    emitToUser(to, 'call:rejected', { from: userId });
  });

  socket.on('call:end', ({ to }) => {
    emitToUser(to, 'call:ended', { from: userId });
  });

  socket.on('disconnect', () => {
    const set = onlineUsers.get(userId);
    if (set) {
      set.delete(socket.id);
      if (set.size === 0) {
        onlineUsers.delete(userId);
      }
    }
    io.emit('presence:update', Array.from(onlineUsers.keys()));
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Bondly backend running on http://localhost:${PORT}`);
  const { initCloudSql } = require('./utils/pgSync');
  initCloudSql().catch((err) => console.error('[Neon/PG] Startup sync skipped:', err.message));
  const baileysAuthDir = path.join(__dirname, 'data', 'baileys_auth');
  if (fs.existsSync(baileysAuthDir)) {
    const { connectBaileys } = require('./utils/baileysClient');
    connectBaileys().catch((err) => console.error('[Baileys] Auto-resume skipped:', err.message));
  }
});
