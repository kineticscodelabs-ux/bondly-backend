const express = require('express');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { authMiddleware, JWT_SECRET } = require('../middleware/auth');
const { getPublicUser } = require('../utils/helpers');
const { dispatchOtp, sendTelegramMessage } = require('../utils/messagingOtp');
const { connectBaileys, logoutBaileys, getBaileysStatus, getBaileysDiagnostics } = require('../utils/baileysClient');
const { syncUserToPg } = require('../utils/pgSync');

const router = express.Router();

// Lightweight in-memory OTP rate limiter (max 5 OTPs per 10 mins per target)
const otpRateMap = new Map();
function checkOtpRateLimit(target) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const timestamps = (otpRateMap.get(target) || []).filter((t) => now - t < windowMs);
  if (timestamps.length >= 5) {
    return false;
  }
  timestamps.push(now);
  otpRateMap.set(target, timestamps);
  return true;
}

// Brute-force protection: max 5 failed OTP verification attempts before invalidating OTPs
const otpFailMap = new Map();
function recordOtpFailure(key) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const fails = (otpFailMap.get(key) || []).filter((t) => now - t < windowMs);
  fails.push(now);
  otpFailMap.set(key, fails);
  return fails.length;
}
function clearOtpFailures(key) {
  otpFailMap.delete(key);
}

function normalizeTarget(channel, raw) {
  const val = (raw || '').trim();
  if (channel === 'whatsapp') {
    return val.replace(/[^\d+]/g, '');
  }
  return val;
}

function generateOtpCode() {
  return String(crypto.randomInt(100000, 999999));
}

function createAndSendOtp({ channel, target, purpose, userId = null }) {
  const code = generateOtpCode();
  const now = Date.now();
  const expiresAt = now + 5 * 60 * 1000;
  db.prepare(`
    INSERT INTO otp_codes (id, user_id, channel, target, purpose, code, expires_at, used, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(uuidv4(), userId, channel, target, purpose, code, expiresAt, now);

  return dispatchOtp(channel, target, code, purpose).then((res) => ({
    ...res,
    code
  }));
}

function verifyOtpRecord({ channel, target, purpose, code }) {
  const key = `${channel}:${target}:${purpose}`;
  const now = Date.now();
  const row = db.prepare(`
    SELECT * FROM otp_codes
    WHERE channel = ? AND target = ? AND purpose = ? AND code = ? AND used = 0 AND expires_at > ?
    ORDER BY created_at DESC
    LIMIT 1
  `).get(channel, target, purpose, String(code || '').trim(), now);

  if (!row) {
    const count = recordOtpFailure(key);
    if (count >= 5) {
      db.prepare('UPDATE otp_codes SET used = 1 WHERE channel = ? AND target = ? AND purpose = ? AND used = 0').run(
        channel, target, purpose
      );
    }
    return null;
  }
  clearOtpFailures(key);
  db.prepare('UPDATE otp_codes SET used = 1 WHERE id = ?').run(row.id);
  return row;
}

function findUserByChannelTarget(channel, target) {
  if (channel === 'whatsapp') {
    return db.prepare('SELECT * FROM users WHERE phone = ?').get(target);
  }
  return db.prepare('SELECT * FROM users WHERE telegram_chat_id = ?').get(target);
}

// 1. Send OTP (generic + channel-specific)
async function handleSendOtp(req, res, forcedChannel = null) {
  try {
    const channel = forcedChannel || req.body.channel;
    const purpose = req.body.purpose || 'login';
    const target = normalizeTarget(channel, req.body.target);

    if (!['telegram', 'whatsapp'].includes(channel)) {
      return res.status(400).json({ error: 'Channel must be telegram or whatsapp' });
    }
    if (!target) {
      return res.status(400).json({ error: 'Target phone or Telegram chat ID is required' });
    }
    if (!checkOtpRateLimit(`${channel}:${target}`)) {
      return res.status(429).json({ error: 'Too many OTP requests. Please wait a few minutes.' });
    }

    let user = null;
    if (purpose === 'login' || purpose === 'recovery') {
      user = findUserByChannelTarget(channel, target);
      if (!user) {
        return res.status(404).json({
          error: `No account linked with this ${channel === 'whatsapp' ? 'WhatsApp number' : 'Telegram ID'}`
        });
      }
    }

    const result = await createAndSendOtp({
      channel,
      target,
      purpose,
      userId: user?.id || null
    });

    res.json({
      ok: true,
      channel,
      target,
      purpose,
      deliveryMode: result.mode,
      message: `OTP sent via ${channel}`
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Failed to send OTP' });
  }
}

router.post('/otp/send', (req, res) => handleSendOtp(req, res));
router.post('/telegram/otp', (req, res) => handleSendOtp(req, res, 'telegram'));
router.post('/whatsapp/otp', (req, res) => handleSendOtp(req, res, 'whatsapp'));

// 2. Signup via Telegram / WhatsApp OTP
async function handleOtpSignup(req, res, forcedChannel = null) {
  try {
    const channel = forcedChannel || req.body.channel;
    const target = normalizeTarget(channel, req.body.target);
    const { code, name, username, password } = req.body;

    if (!['telegram', 'whatsapp'].includes(channel) || !target || !code || !name || !username || !password) {
      return res.status(400).json({ error: 'All fields including OTP code are required' });
    }

    const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    if (cleanUsername.length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 alphanumeric characters' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const otpRow = verifyOtpRecord({ channel, target, purpose: 'signup', code });
    if (!otpRow) {
      return res.status(400).json({ error: 'Invalid or expired OTP code' });
    }

    const existingUser = db.prepare('SELECT id FROM users WHERE username = ?').get(cleanUsername);
    if (existingUser) {
      return res.status(409).json({ error: 'Username already taken' });
    }
    if (findUserByChannelTarget(channel, target)) {
      return res.status(409).json({ error: `This ${channel} account is already registered` });
    }

    const id = uuidv4();
    const passwordHash = bcrypt.hashSync(password, 10);
    const email = `${cleanUsername}@${channel}.bondly.local`;
    const avatar = `https://api.dicebear.com/9.x/avataaars/svg?seed=${encodeURIComponent(cleanUsername)}`;
    const cover = 'https://images.unsplash.com/photo-1557683316-973673baf926?w=1200&q=80';
    const phone = channel === 'whatsapp' ? target : '';
    const telegramChatId = channel === 'telegram' ? target : '';
    const now = Date.now();

    db.prepare(`
      INSERT INTO users (id, name, username, email, password_hash, phone, telegram_chat_id, two_fa_enabled, two_fa_channel, avatar, cover, bio, location, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, 'Hey there! I am on Bondly.', '', ?)
    `).run(id, name.trim(), cleanUsername, email, passwordHash, phone, telegramChatId, channel, avatar, cover, now);

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    syncUserToPg(user);
    const token = jwt.sign({ userId: id }, JWT_SECRET, { expiresIn: '7d' });
    res.status(201).json({ token, user: getPublicUser(user) });
  } catch (err) {
    console.error('OTP signup error:', err);
    res.status(500).json({ error: 'Server error during OTP signup' });
  }
}

router.post('/signup', (req, res) => handleOtpSignup(req, res));
router.post('/telegram/signup', (req, res) => handleOtpSignup(req, res, 'telegram'));
router.post('/whatsapp/signup', (req, res) => handleOtpSignup(req, res, 'whatsapp'));

// 3. Passwordless Login via Telegram / WhatsApp OTP
function handleOtpLogin(req, res, forcedChannel = null) {
  const channel = forcedChannel || req.body.channel;
  const target = normalizeTarget(channel, req.body.target);
  const { code } = req.body;

  if (!['telegram', 'whatsapp'].includes(channel) || !target || !code) {
    return res.status(400).json({ error: 'Channel, target, and OTP code are required' });
  }

  const otpRow = verifyOtpRecord({ channel, target, purpose: 'login', code });
  if (!otpRow) {
    return res.status(400).json({ error: 'Invalid or expired OTP code' });
  }

  const user = findUserByChannelTarget(channel, target);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  const token = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: getPublicUser(user) });
}

router.post('/login', (req, res) => handleOtpLogin(req, res));
router.post('/telegram/login', (req, res) => handleOtpLogin(req, res, 'telegram'));
router.post('/whatsapp/login', (req, res) => handleOtpLogin(req, res, 'whatsapp'));

// 4. 2FA Setup (link phone/telegram & enable/disable) + 2FA Verify
router.post('/2fa/toggle', authMiddleware, (req, res) => {
  const { enabled, channel, target } = req.body;
  if (!['telegram', 'whatsapp'].includes(channel)) {
    return res.status(400).json({ error: 'Channel must be telegram or whatsapp' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const cleanTarget = normalizeTarget(channel, target);
  if (enabled && !cleanTarget) {
    return res.status(400).json({
      error: `Provide your ${channel === 'whatsapp' ? 'WhatsApp phone number' : 'Telegram Chat ID'} to enable 2FA`
    });
  }

  const nextPhone = channel === 'whatsapp' && cleanTarget ? cleanTarget : user.phone;
  const nextTg = channel === 'telegram' && cleanTarget ? cleanTarget : user.telegram_chat_id;

  db.prepare(`
    UPDATE users SET phone = ?, telegram_chat_id = ?, two_fa_enabled = ?, two_fa_channel = ?
    WHERE id = ?
  `).run(nextPhone, nextTg, enabled ? 1 : 0, channel, req.userId);

  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
  syncUserToPg(updated);
  res.json({ user: getPublicUser(updated) });
});

router.post('/2fa/verify', (req, res) => {
  const { userId, code } = req.body;
  if (!userId || !code) {
    return res.status(400).json({ error: 'User ID and 2FA code are required' });
  }

  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const channel = user.two_fa_channel || 'whatsapp';
  const target = channel === 'telegram' ? user.telegram_chat_id : user.phone;

  const otpRow = verifyOtpRecord({ channel, target, purpose: '2fa', code });
  if (!otpRow) {
    return res.status(400).json({ error: 'Invalid or expired 2FA code' });
  }

  const token = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: getPublicUser(user) });
});

// 5. Account Recovery (Forgot Password via Telegram / WhatsApp OTP)
router.post('/recovery/request', async (req, res) => {
  try {
    const { channel, target } = req.body;
    if (!['telegram', 'whatsapp'].includes(channel)) {
      return res.status(400).json({ error: 'Channel must be telegram or whatsapp' });
    }
    const cleanTarget = normalizeTarget(channel, target);
    const user = findUserByChannelTarget(channel, cleanTarget);
    if (!user) {
      return res.status(404).json({ error: 'No account found with this contact' });
    }

    const result = await createAndSendOtp({
      channel,
      target: cleanTarget,
      purpose: 'recovery',
      userId: user.id
    });

    res.json({
      ok: true,
      channel,
      target: cleanTarget,
      deliveryMode: result.mode,
      message: `Recovery OTP sent via ${channel}`
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Failed to send recovery OTP' });
  }
});

router.post('/recovery/reset', (req, res) => {
  const { channel, target, code, newPassword } = req.body;
  if (!['telegram', 'whatsapp'].includes(channel) || !target || !code || !newPassword) {
    return res.status(400).json({ error: 'All fields are required' });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }

  const cleanTarget = normalizeTarget(channel, target);
  const otpRow = verifyOtpRecord({ channel, target: cleanTarget, purpose: 'recovery', code });
  if (!otpRow) {
    return res.status(400).json({ error: 'Invalid or expired recovery OTP' });
  }

  const user = findUserByChannelTarget(channel, cleanTarget);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  syncUserToPg(updated);

  res.json({ ok: true, message: 'Password reset successful. You can now log in.' });
});

// 6. Webhooks for Telegram Bot & WhatsApp Cloud API (+ Cross-App Story/Fragment Bridge)
router.post('/telegram/webhook', async (req, res) => {
  try {
    const msg = req.body?.message;
    const chatId = msg?.chat?.id ? String(msg.chat.id) : null;
    const text = (msg?.text || '').trim();
    if (!chatId || !text) return res.json({ ok: true });

    if (text.startsWith('/start')) {
      await sendTelegramMessage(
        chatId,
        `Welcome to Bondly Bot! Your Telegram Chat ID is: ${chatId}\n\nCommands:\n/fragment <text> — Post a Fragment\n/story <text> — Post a 24h Story`
      ).catch(() => {});
      return res.json({ ok: true });
    }

    const user = db.prepare('SELECT id, name FROM users WHERE telegram_chat_id = ?').get(chatId);
    if (!user) return res.json({ ok: true });

    if (text.startsWith('/fragment ')) {
      const content = text.slice(10).trim();
      if (content) {
        const now = Date.now();
        db.prepare(`
          INSERT INTO posts (id, user_id, content, media_url, media_type, category, shares_count, created_at, updated_at)
          VALUES (?, ?, ?, '', '', 'fragment', 0, ?, ?)
        `).run(uuidv4(), user.id, content, now, now);
        await sendTelegramMessage(chatId, 'Published as a Fragment on Bondly!').catch(() => {});
      }
    } else if (text.startsWith('/story ')) {
      const content = text.slice(7).trim();
      if (content) {
        const now = Date.now();
        db.prepare(`
          INSERT INTO stories (id, user_id, media_url, media_type, text_content, bg_color, created_at, expires_at)
          VALUES (?, ?, '', 'text', ?, 'linear-gradient(135deg, #6366f1, #ec4899)', ?, ?)
        `).run(uuidv4(), user.id, content, now, now + 86400000);
        await sendTelegramMessage(chatId, 'Published as a 24h Story on Bondly!').catch(() => {});
      }
    }
    res.json({ ok: true });
  } catch {
    res.json({ ok: true });
  }
});

router.get('/whatsapp/webhook', (req, res) => {
  const verifyToken = process.env.WHATSAPP_VERIFY_TOKEN || 'bondly_whatsapp_verify';
  if (req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === verifyToken) {
    return res.status(200).send(req.query['hub.challenge']);
  }
  res.sendStatus(403);
});

router.post('/whatsapp/webhook', (req, res) => {
  res.sendStatus(200);
});

// 7. Admin-Only Baileys WhatsApp Session Management (fail-closed if ADMIN_SECRET unset)
function requireAdminKey(req, res, next) {
  const adminSecret = process.env.ADMIN_SECRET;
  const provided = req.headers['x-admin-key'];
  if (!adminSecret || typeof provided !== 'string') {
    return res.status(403).json({ error: 'Admin authorization required' });
  }
  const a = Buffer.from(adminSecret);
  const b = Buffer.from(provided);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(403).json({ error: 'Invalid admin key' });
  }
  next();
}

async function inspectCloudApiHealth() {
  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    return { configured: false, healthy: false, error: 'WHATSAPP_TOKEN or WHATSAPP_PHONE_NUMBER_ID not set' };
  }
  try {
    const resp = await fetch(`https://graph.facebook.com/v20.0/${encodeURIComponent(phoneNumberId)}?fields=verified_name,quality_rating`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(4000)
    });
    const data = await resp.json().catch(() => ({}));
    if (!resp.ok) {
      return {
        configured: true,
        healthy: false,
        statusCode: resp.status,
        error: data.error?.message || `Meta Graph API returned ${resp.status}`
      };
    }
    return {
      configured: true,
      healthy: true,
      verifiedName: data.verified_name || null,
      qualityRating: data.quality_rating || null
    };
  } catch (err) {
    return {
      configured: true,
      healthy: false,
      error: err?.message || 'Could not reach Meta Graph API'
    };
  }
}

router.get('/whatsapp/health', async (req, res) => {
  const baileys = getBaileysDiagnostics();
  const cloudApi = await inspectCloudApiHealth();

  const activeMode = baileys.connected
    ? 'baileys'
    : cloudApi.healthy
    ? 'cloud_api'
    : 'down';
  const up = activeMode !== 'down';

  const issues = [];
  if (!baileys.connected) {
    if (baileys.status === 'qr_ready') {
      issues.push('Baileys is waiting for QR code scan in WhatsApp Linked Devices.');
    } else if (baileys.status === 'connecting') {
      issues.push('Baileys is currently attempting to connect...');
    } else {
      const reason = baileys.lastDisconnectReason || baileys.lastError || 'Not connected';
      const codeInfo = baileys.lastDisconnectCode ? ` (code ${baileys.lastDisconnectCode})` : '';
      issues.push(`Baileys disconnected${codeInfo}: ${reason}`);
    }
    if (!baileys.hasAuthCreds) {
      issues.push('No saved Baileys session (creds.json missing) — admin must connect & scan QR.');
    }
  }
  if (!cloudApi.configured) {
    issues.push('Meta Cloud API fallback is not configured (WHATSAPP_TOKEN / WHATSAPP_PHONE_NUMBER_ID missing).');
  } else if (!cloudApi.healthy) {
    issues.push(`Meta Cloud API error: ${cloudApi.error}`);
  }

  const payload = {
    up,
    status: up ? 'UP' : 'DOWN',
    activeMode,
    checkedAt: new Date().toISOString(),
    issues,
    baileys,
    cloudApi
  };

  if (!up && req.query.strict === '1') {
    return res.status(503).json(payload);
  }
  res.json(payload);
});

router.get('/whatsapp/baileys/status', requireAdminKey, (req, res) => {
  res.json(getBaileysStatus());
});

router.post('/whatsapp/baileys/connect', requireAdminKey, async (req, res) => {
  try {
    const status = await connectBaileys();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to start Baileys' });
  }
});

router.post('/whatsapp/baileys/logout', requireAdminKey, async (req, res) => {
  const status = await logoutBaileys();
  res.json(status);
});

module.exports = { router, createAndSendOtp };
