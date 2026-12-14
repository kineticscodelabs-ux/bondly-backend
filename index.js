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
const { initCloudSql, schedulePgSync, restoreBaileysAuthFromPg } = require('./utils/pgSync');

const authRoutes = require('./routes/auth');
const { router: messagingAuthRoutes } = require('./routes/messagingAuth');
const userRoutes = require('./routes/users');
const postRoutes = require('./routes/posts');
const storyRoutes = require('./routes/stories');
const messageRoutes = require('./routes/messages');
const notificationRoutes = require('./routes/notifications');
const integrationRoutes = require('./routes/integrations');
const { router: settingsRoutes } = require('./routes/settings');
const { router: aiRoutes } = require('./routes/ai');
const groupRoutes = require('./routes/groups');
const liveRoutes = require('./routes/live');
const analyticsRoutes = require('./routes/analytics');
const phase2Routes = require('./routes/phase2');
const phase3Routes = require('./routes/phase3');
const mlRoutes = require('./routes/ml');
const pushRoutes = require('./routes/push');
const { sendCallPushToUser } = require('./utils/webPush');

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
      const cleanOrigin = origin ? origin.replace(/\/+$/, '') : '';
      if (
        !origin ||
        allowedOrigins.includes(cleanOrigin) ||
        cleanOrigin.endsWith('.vercel.app') ||
        cleanOrigin.endsWith('kineticcodelabs.in') ||
        cleanOrigin.includes('onrender.com')
      ) {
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
app.use('/api', (req, res, next) => {
  if (['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method) && req.path !== '/ml/telemetry') {
    res.on('finish', () => {
      if (res.statusCode < 400) schedulePgSync();
    });
  }
  next();
});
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
app.use('/api/ai', aiRoutes);
app.use('/api/groups', groupRoutes);
app.use('/api/live', liveRoutes);
app.use('/api/analytics', analyticsRoutes);
app.use('/api/phase2', phase2Routes);
app.use('/api/phase3', phase3Routes);
app.use('/api/ml', mlRoutes);
app.use('/api/push', pushRoutes);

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

app.get('/admin/whatsapp', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Bondly Admin — WhatsApp Gateway</title>
  <style>
    body { font-family: system-ui, sans-serif; background: #0b0f17; color: #f1f5f9; display: flex; justify-content: center; align-items: center; min-height: 100vh; margin: 0; padding: 16px; }
    .card { background: #131a26; border: 1px solid #263143; border-radius: 16px; padding: 24px; max-width: 400px; width: 100%; text-align: center; }
    input { width: 100%; box-sizing: border-box; padding: 10px 12px; border-radius: 10px; border: 1px solid #263143; background: #0b0f17; color: #fff; margin: 12px 0; }
    .row { display: flex; gap: 8px; }
    button { flex: 1; padding: 10px 14px; border-radius: 10px; border: none; font-weight: 600; cursor: pointer; background: #3b82f6; color: #fff; }
    button.sec { background: #1e293b; }
    img { width: 240px; height: 240px; background: #fff; padding: 10px; border-radius: 12px; margin-top: 16px; }
    .status { margin-top: 12px; font-size: 0.9rem; color: #94a3b8; }
    .ok { color: #22c55e; font-weight: 700; }
    .err { color: #f87171; }
  </style>
</head>
<body>
  <div class="card">
    <h2>Bondly WhatsApp Gateway</h2>
    <p style="color:#94a3b8;font-size:0.86rem;">Owner-only QR linking (auto-refreshes every 2s)</p>
    <input id="key" type="password" placeholder="Enter ADMIN_SECRET" />
    <div class="row">
      <button onclick="startConnect()">Connect / Show QR</button>
      <button class="sec" onclick="resetSession()">Reset</button>
    </div>
    <div id="status" class="status">Enter ADMIN_SECRET and click Connect</div>
    <div id="qrBox"></div>
  </div>
  <script>
    let pollTimer = null;
    function getKey() { return document.getElementById('key').value.trim(); }
    async function pollStatus() {
      const k = getKey();
      if (!k) return;
      const r = await fetch('/api/auth/whatsapp/baileys/status', { headers: { 'x-admin-key': k } });
      const d = await r.json();
      const st = document.getElementById('status');
      const qb = document.getElementById('qrBox');
      if (!r.ok) {
        st.innerHTML = '<span class="err">' + (d.error || 'Unauthorized') + '</span>';
        clearInterval(pollTimer);
        return;
      }
      if (d.connected) {
        st.innerHTML = '<span class="ok">WhatsApp Connected!</span>';
        qb.innerHTML = '';
        clearInterval(pollTimer);
      } else if (d.qrDataUrl) {
        st.textContent = 'Scan QR in WhatsApp -> Linked Devices (auto-updating)';
        qb.innerHTML = '<img src="' + d.qrDataUrl + '" alt="QR" />';
      } else {
        const extra = d.lastDisconnectReason || d.lastError;
        const codeTxt = d.lastDisconnectCode ? ' (code ' + d.lastDisconnectCode + ')' : '';
        st.innerHTML = 'Status: ' + d.status + '...' + (extra ? '<br><span class="err">' + extra + codeTxt + '</span>' : '');
      }
    }
    async function startConnect() {
      const k = getKey();
      if (!k) return alert('Enter ADMIN_SECRET first');
      document.getElementById('status').textContent = 'Starting Baileys...';
      const r = await fetch('/api/auth/whatsapp/baileys/connect', { method: 'POST', headers: { 'x-admin-key': k } });
      const d = await r.json();
      if (!r.ok) {
        document.getElementById('status').innerHTML = '<span class="err">' + (d.error || 'Error') + '</span>';
        return;
      }
      clearInterval(pollTimer);
      pollStatus();
      pollTimer = setInterval(pollStatus, 2000);
    }
    async function resetSession() {
      const k = getKey();
      if (!k) return alert('Enter ADMIN_SECRET first');
      clearInterval(pollTimer);
      await fetch('/api/auth/whatsapp/baileys/logout', { method: 'POST', headers: { 'x-admin-key': k } });
      document.getElementById('qrBox').innerHTML = '';
      document.getElementById('status').textContent = 'Session cleared. Click Connect / Show QR.';
    }
  </script>
</body>
</html>`);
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

// Map<userId, { peerId, callType, status, offer, caller, updatedAt }>
const activeCalls = new Map();

io.on('connection', (socket) => {
  const userId = socket.userId;
  if (!onlineUsers.has(userId)) {
    onlineUsers.set(userId, new Set());
  }
  onlineUsers.get(userId).add(socket.id);

  io.emit('presence:update', Array.from(onlineUsers.keys()));

  // Restore incoming call notification if user refreshed while ringing
  const pendingCall = activeCalls.get(userId);
  if (pendingCall && Date.now() - pendingCall.updatedAt < 120000 && pendingCall.status === 'incoming') {
    socket.emit('call:incoming', {
      from: pendingCall.peerId,
      offer: pendingCall.offer,
      callType: pendingCall.callType,
      caller: pendingCall.caller
    });
  }

  socket.on('typing:start', ({ to }) => {
    emitToUser(to, 'typing:start', { from: userId });
  });

  socket.on('typing:stop', ({ to }) => {
    emitToUser(to, 'typing:stop', { from: userId });
  });

  // WebRTC Voice & Video Call Signaling (+ Offline Missed Call WhatsApp/Telegram Alert)
  const isBlockedPair = (a, b) => !!db.prepare(
    `SELECT 1 FROM user_relations WHERE ((user_id = ? AND target_id = ?) OR (user_id = ? AND target_id = ?)) AND type = 'blocked'`
  ).get(a, b, b, a);

  socket.on('call:offer', ({ to, offer, callType, caller }) => {
    if (!to || isBlockedPair(userId, to)) return;
    activeCalls.set(to, { peerId: userId, callType, status: 'incoming', offer, caller, updatedAt: Date.now() });
    activeCalls.set(userId, { peerId: to, callType, status: 'calling', updatedAt: Date.now() });
    const targetSockets = onlineUsers.get(to);
    if (!targetSockets || targetSockets.size === 0) {
      sendCallPushToUser(to, {
        type: 'incoming_call',
        callerId: userId,
        callerName: caller?.name || 'Bondly User',
        callerAvatar: caller?.avatar || '/icon.png',
        callType: callType || 'audio'
      }).catch(() => {});

      const peer = db.prepare('SELECT phone, telegram_chat_id FROM users WHERE id = ?').get(to);
      if (peer) {
        const { sendWhatsAppMessage, sendTelegramMessage } = require('./utils/messagingOtp');
        const txt = `Bondly Incoming ${callType === 'video' ? 'Video' : 'Voice'} Call from ${caller?.name || 'a friend'}. Open Bondly to answer!`;
        if (peer.telegram_chat_id) sendTelegramMessage(peer.telegram_chat_id, txt).catch(() => {});
        else if (peer.phone) sendWhatsAppMessage(peer.phone, txt).catch(() => {});
      }
      return;
    }
    emitToUser(to, 'call:incoming', {
      from: userId,
      offer,
      callType, // 'video' | 'audio'
      caller
    });
  });

  socket.on('call:answer', ({ to, answer }) => {
    const c1 = activeCalls.get(userId);
    const c2 = activeCalls.get(to);
    if (c1) activeCalls.set(userId, { ...c1, status: 'connected', updatedAt: Date.now() });
    if (c2) activeCalls.set(to, { ...c2, status: 'connected', updatedAt: Date.now() });
    emitToUser(to, 'call:answered', { from: userId, answer });
  });

  socket.on('call:ice-candidate', ({ to, candidate }) => {
    if (!to || isBlockedPair(userId, to)) return;
    emitToUser(to, 'call:ice-candidate', { from: userId, candidate });
  });

  socket.on('call:reject', ({ to }) => {
    activeCalls.delete(userId);
    if (to) activeCalls.delete(to);
    emitToUser(to, 'call:rejected', { from: userId });
  });

  socket.on('call:end', ({ to }) => {
    activeCalls.delete(userId);
    if (to) activeCalls.delete(to);
    emitToUser(to, 'call:ended', { from: userId });
  });

  socket.on('call:rejoin', ({ to, callType }) => {
    if (!to || isBlockedPair(userId, to)) return;
    emitToUser(to, 'call:peer-rejoined', { from: userId, callType });
  });

  socket.on('call:raise-hand', ({ to, raised, name }) => {
    if (!to) return;
    emitToUser(to, 'call:raise-hand', { from: userId, raised: !!raised, name });
  });

  socket.on('call:reaction', ({ to, emoji, name }) => {
    if (!to || !emoji) return;
    emitToUser(to, 'call:reaction', { from: userId, emoji, name });
  });

  socket.on('call:invite', ({ to, callType, caller }) => {
    if (!to || isBlockedPair(userId, to)) return;
    emitToUser(to, 'call:invited', { from: userId, callType, caller });
  });

  // Phase 2: Group Rooms & Live Stream Real-Time Events
  socket.on('group:join', ({ groupId }) => {
    if (groupId) socket.join(`group:${groupId}`);
  });

  socket.on('group:leave', ({ groupId }) => {
    if (groupId) socket.leave(`group:${groupId}`);
  });

  socket.on('live:join', ({ streamId }) => {
    if (!streamId) return;
    socket.join(`live:${streamId}`);
    const count = io.sockets.adapter.rooms.get(`live:${streamId}`)?.size || 1;
    io.to(`live:${streamId}`).emit('live:viewers', { streamId, count });
  });

  socket.on('live:leave', ({ streamId }) => {
    if (!streamId) return;
    socket.leave(`live:${streamId}`);
    const count = io.sockets.adapter.rooms.get(`live:${streamId}`)?.size || 0;
    io.to(`live:${streamId}`).emit('live:viewers', { streamId, count });
  });

  socket.on('live:comment', ({ streamId, author, text }) => {
    if (!streamId || !text) return;
    io.to(`live:${streamId}`).emit('live:comment', {
      id: Date.now() + Math.random(),
      author,
      text: String(text).slice(0, 200),
      createdAt: Date.now()
    });
  });

  socket.on('live:reaction', ({ streamId, emoji }) => {
    if (!streamId || !emoji) return;
    io.to(`live:${streamId}`).emit('live:reaction', { id: Date.now() + Math.random(), emoji });
  });

  // Live Stream WebRTC Broadcast Signaling (1-to-many host -> viewers)
  socket.on('live:watcher-join', ({ streamId, hostId }) => {
    if (!streamId || !hostId) return;
    emitToUser(hostId, 'live:watcher-join', { streamId, watcherId: userId });
  });

  socket.on('live:offer', ({ to, streamId, offer }) => {
    if (!to || !streamId || !offer) return;
    emitToUser(to, 'live:offer', { from: userId, streamId, offer });
  });

  socket.on('live:answer', ({ to, streamId, answer }) => {
    if (!to || !streamId || !answer) return;
    emitToUser(to, 'live:answer', { from: userId, streamId, answer });
  });

  socket.on('live:ice', ({ to, streamId, candidate }) => {
    if (!to || !streamId || !candidate) return;
    emitToUser(to, 'live:ice', { from: userId, streamId, candidate });
  });

  // Co-Vibe Watch Together & Vanish Screenshot Alert
  socket.on('covibe:join', ({ roomId }) => {
    if (roomId) socket.join(`covibe:${roomId}`);
  });

  socket.on('covibe:sync', ({ roomId, videoUrl, currentTime, playing }) => {
    if (!roomId) return;
    socket.to(`covibe:${roomId}`).emit('covibe:sync', { videoUrl, currentTime, playing, from: userId });
  });

  socket.on('chat:screenshot_alert', ({ to, byName }) => {
    emitToUser(to, 'chat:screenshot_alert', { from: userId, byName });
  });

  socket.on('disconnect', () => {
    const set = onlineUsers.get(userId);
    if (set) {
      set.delete(socket.id);
      if (set.size === 0) {
        onlineUsers.delete(userId);
        try {
          db.prepare('UPDATE users SET last_seen = ? WHERE id = ?').run(Date.now(), userId);
        } catch {}
      }
    }
    io.emit('presence:update', Array.from(onlineUsers.keys()));
  });
});

const PORT = process.env.PORT || 3000;
(async () => {
  await initCloudSql().catch((err) => console.error('[Neon/PG] Startup sync skipped:', err.message));
  const baileysAuthDir = path.join(__dirname, 'data', 'baileys_auth');
  await restoreBaileysAuthFromPg(baileysAuthDir).catch(() => {});
  server.listen(PORT, () => {
    console.log(`Bondly backend running on http://localhost:${PORT}`);
    if (fs.existsSync(path.join(baileysAuthDir, 'creds.json'))) {
      const { connectBaileys } = require('./utils/baileysClient');
      connectBaileys().catch((err) => console.error('[Baileys] Auto-resume skipped:', err.message));
    }
  });
})();
