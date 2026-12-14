const express = require('express');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { authMiddleware, JWT_SECRET } = require('../middleware/auth');
const { getPublicUser } = require('../utils/helpers');
const { dispatchOtp, sendTelegramMessage } = require('../utils/messagingOtp');
const { connectBaileys, logoutBaileys, getBaileysStatus, getBaileysDiagnostics } = require('../utils/baileysClient');
const { syncUserToPg, wipeAllAppDataFromPg } = require('../utils/pgSync');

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
function isOtpLocked(key) {
  const now = Date.now();
  const windowMs = 15 * 60 * 1000;
  const fails = (otpFailMap.get(key) || []).filter((t) => now - t < windowMs);
  otpFailMap.set(key, fails);
  return fails.length >= 5;
}

function normalizePhoneDigits(raw) {
  let digits = String(raw || '').replace(/[^\d]/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    digits = `91${digits}`;
  }
  return digits;
}

function normalizeTarget(channel, raw) {
  const val = (raw || '').trim();
  if (channel === 'whatsapp') {
    const digits = normalizePhoneDigits(val);
    return digits.length >= 8 ? `+${digits}` : '';
  }
  return val;
}

function generateOtpCode() {
  return String(crypto.randomInt(100000, 999999));
}

function safeCodeEquals(a, b) {
  const bufA = Buffer.from(String(a || '').trim());
  const bufB = Buffer.from(String(b || '').trim());
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function createAndSendOtp({ channel, target, purpose, userId = null }) {
  const code = generateOtpCode();
  const now = Date.now();
  const expiresAt = now + 5 * 60 * 1000;
  db.prepare('UPDATE otp_codes SET used = 1 WHERE channel = ? AND target = ? AND purpose = ? AND used = 0').run(
    channel,
    target,
    purpose
  );
  db.prepare(`
    INSERT INTO otp_codes (id, user_id, channel, target, purpose, code, expires_at, used, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(uuidv4(), userId, channel, target, purpose, code, expiresAt, now);

  return dispatchOtp(channel, target, code, purpose).then((res) => ({
    ...res,
    code
  }));
}

function verifyOtpRecord({ channel, target, purpose, code, userId = null }) {
  const key = `${channel}:${target}:${purpose}`;
  if (isOtpLocked(key)) {
    return null;
  }
  const now = Date.now();
  const row = userId
    ? db.prepare(`
        SELECT * FROM otp_codes
        WHERE channel = ? AND target = ? AND purpose = ? AND user_id = ? AND used = 0 AND expires_at > ?
        ORDER BY created_at DESC
        LIMIT 1
      `).get(channel, target, purpose, userId, now)
    : db.prepare(`
        SELECT * FROM otp_codes
        WHERE channel = ? AND target = ? AND purpose = ? AND used = 0 AND expires_at > ?
        ORDER BY created_at DESC
        LIMIT 1
      `).get(channel, target, purpose, now);

  if (!row || !safeCodeEquals(row.code, code)) {
    const count = recordOtpFailure(key);
    if (count >= 5) {
      db.prepare('UPDATE otp_codes SET used = 1 WHERE channel = ? AND target = ? AND purpose = ? AND used = 0').run(
        channel, target, purpose
      );
    }
    return null;
  }
  clearOtpFailures(key);
  const res = db.prepare('UPDATE otp_codes SET used = 1 WHERE id = ? AND used = 0').run(row.id);
  if (res.changes !== 1) return null;
  return row;
}

function findUsersByChannelTarget(channel, target) {
  if (channel === 'whatsapp') {
    const digits = normalizePhoneDigits(target);
    if (!digits) return [];
    return db.prepare("SELECT * FROM users WHERE REPLACE(phone, '+', '') = ? ORDER BY created_at ASC").all(digits);
  }
  return db.prepare('SELECT * FROM users WHERE telegram_chat_id = ? ORDER BY created_at ASC').all(target);
}

function findUserByChannelTarget(channel, target) {
  return findUsersByChannelTarget(channel, target)[0] || null;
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
    if (purpose === 'signup') {
      const existingCount = findUsersByChannelTarget(channel, target).length;
      if (existingCount >= 3) {
        return res.status(400).json({
          error: `Maximum 3 accounts allowed per ${channel === 'whatsapp' ? 'phone number' : 'Telegram ID'}`
        });
      }
    } else if (purpose === 'login' || purpose === 'recovery') {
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

    const existingUser = db.prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?)').get(cleanUsername);
    if (existingUser) {
      return res.status(409).json({ error: 'Username already taken' });
    }
    const linkedCount = findUsersByChannelTarget(channel, target).length;
    if (linkedCount >= 3) {
      return res.status(400).json({
        error: `Maximum 3 accounts allowed per ${channel === 'whatsapp' ? 'phone number' : 'Telegram account'}`
      });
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
    db.indexUserSearchChunks?.(user);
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
  const { userId, code, trustDevice } = req.body;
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
  const trustedDeviceToken = trustDevice
    ? jwt.sign({ userId: user.id, purpose: 'trusted_device' }, JWT_SECRET, { expiresIn: '30d' })
    : null;
  res.json({ token, trustedDeviceToken, user: getPublicUser(user) });
});

// 5. Account Recovery (Forgot Password via Telegram (default) / WhatsApp OTP — Username Priority -> Phone/Telegram Multi-Account)
function formatRecoveryAccount(u) {
  return {
    id: u.id,
    name: u.name,
    username: u.username,
    avatar: u.avatar,
    hasTelegram: Boolean(u.telegram_chat_id),
    hasWhatsapp: Boolean(u.phone)
  };
}

function lookupRecoveryAccounts(identifier) {
  const raw = String(identifier || '').trim();
  if (!raw) return { matchType: null, accounts: [] };

  // Priority 1: Exact Username or Email match (1 account)
  const cleanUsername = raw.replace(/^@/, '').toLowerCase();
  const byUsername = db.prepare('SELECT * FROM users WHERE LOWER(username) = ? OR LOWER(email) = ?').get(cleanUsername, cleanUsername);
  if (byUsername) {
    return { matchType: 'username', accounts: [byUsername] };
  }

  // Priority 2: Phone number OR Telegram Chat ID (up to 3 accounts)
  const digits = normalizePhoneDigits(raw);
  let matches = [];
  if (digits.length >= 6) {
    matches = db
      .prepare("SELECT * FROM users WHERE REPLACE(phone, '+', '') = ? OR telegram_chat_id = ? ORDER BY created_at ASC LIMIT 10")
      .all(digits, raw);
  }
  if (matches.length === 0) {
    matches = db.prepare('SELECT * FROM users WHERE telegram_chat_id = ? ORDER BY created_at ASC LIMIT 10').all(raw);
  }
  return { matchType: 'contact', accounts: matches };
}

router.post('/recovery/lookup', (req, res) => {
  const identifier = (req.body.identifier || req.body.target || '').trim();
  if (!identifier) {
    return res.status(400).json({ error: 'Enter your username, phone number, or Telegram Chat ID' });
  }
  const { matchType, accounts } = lookupRecoveryAccounts(identifier);
  if (accounts.length === 0) {
    return res.status(404).json({ error: 'No account found with that username, phone, or Telegram ID' });
  }
  res.json({
    matchType,
    accounts: accounts.map(formatRecoveryAccount)
  });
});

router.post('/recovery/request', async (req, res) => {
  try {
    const { userId, identifier } = req.body;
    let channel = req.body.channel || 'telegram';
    if (!['telegram', 'whatsapp'].includes(channel)) {
      return res.status(400).json({ error: 'Channel must be telegram or whatsapp' });
    }

    let user = null;
    if (userId) {
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
    } else if (identifier) {
      const found = lookupRecoveryAccounts(identifier);
      if (found.accounts.length > 1) {
        return res.status(409).json({
          selectAccount: true,
          accounts: found.accounts.map(formatRecoveryAccount),
          error: 'Multiple accounts found. Select which account to reset.'
        });
      }
      user = found.accounts[0] || null;
    } else if (req.body.target) {
      const cleanTarget = normalizeTarget(channel, req.body.target);
      user = findUserByChannelTarget(channel, cleanTarget);
    }

    if (!user) {
      return res.status(404).json({ error: 'No account found with this contact' });
    }

    // Prefer requested channel, but automatically fall back to whichever contact channel is linked
    let deliveryTarget = channel === 'telegram' ? user.telegram_chat_id : user.phone;
    if (!deliveryTarget && channel === 'telegram' && user.phone) {
      channel = 'whatsapp';
      deliveryTarget = user.phone;
    } else if (!deliveryTarget && channel === 'whatsapp' && user.telegram_chat_id) {
      channel = 'telegram';
      deliveryTarget = user.telegram_chat_id;
    }
    if (!deliveryTarget) {
      return res.status(400).json({
        error: `No WhatsApp number or Telegram Chat ID is linked to @${user.username}. Link one in Settings -> Account & 2FA Security.`
      });
    }

    if (!checkOtpRateLimit(`recovery:${user.id}`)) {
      return res.status(429).json({ error: 'Too many recovery attempts. Please wait a few minutes.' });
    }

    const result = await createAndSendOtp({
      channel,
      target: deliveryTarget,
      purpose: 'recovery',
      userId: user.id
    });

    res.json({
      ok: true,
      userId: user.id,
      username: user.username,
      channel,
      deliveryMode: result.mode,
      message: `Recovery OTP sent via ${channel} for @${user.username}`
    });
  } catch (err) {
    res.status(err.statusCode || 500).json({ error: err.message || 'Failed to send recovery OTP' });
  }
});

router.post('/recovery/reset', (req, res) => {
  const { userId, channel = 'telegram', target, code, newPassword } = req.body;
  if (!['telegram', 'whatsapp'].includes(channel) || !code || !newPassword) {
    return res.status(400).json({ error: 'Channel, OTP code, and new password are required' });
  }
  if (newPassword.length < 6) {
    return res.status(400).json({ error: 'New password must be at least 6 characters' });
  }

  let user = null;
  if (userId) {
    user = db.prepare('SELECT * FROM users WHERE id = ?').get(userId);
  } else if (target) {
    user = findUserByChannelTarget(channel, normalizeTarget(channel, target));
  }
  if (!user) return res.status(404).json({ error: 'User not found' });

  const expectedTarget = channel === 'telegram' ? user.telegram_chat_id : user.phone;
  const otpRow = verifyOtpRecord({
    channel,
    target: expectedTarget,
    purpose: 'recovery',
    code,
    userId: user.id
  });
  if (!otpRow) {
    return res.status(400).json({ error: 'Invalid or expired recovery OTP' });
  }

  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, user.id);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(user.id);
  syncUserToPg(updated);

  res.json({ ok: true, message: `Password reset successful for @${user.username}. You can now log in.` });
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

router.get('/admin/stats', requireAdminKey, (req, res) => {
  const usersCount = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
  const postsCount = db.prepare('SELECT COUNT(*) AS c FROM posts').get().c;
  const storiesCount = db.prepare('SELECT COUNT(*) AS c FROM stories WHERE expires_at > ?').get(Date.now()).c;
  const messagesCount = db.prepare('SELECT COUNT(*) AS c FROM messages').get().c;
  const notificationsCount = db.prepare('SELECT COUNT(*) AS c FROM notifications').get().c;
  const recentUsers = db
    .prepare('SELECT id, name, username, phone, telegram_chat_id, created_at FROM users ORDER BY created_at DESC LIMIT 10')
    .all();
  res.json({
    usersCount,
    postsCount,
    storiesCount,
    messagesCount,
    notificationsCount,
    whatsapp: getBaileysDiagnostics(),
    recentUsers
  });
});

// 8. Admin-Only Production Wipe (clears test users, posts, media, chats; preserves Baileys WhatsApp session)
router.post('/admin/wipe-all', requireAdminKey, async (req, res) => {
  try {
    const tables = [
      'post_search_chunks',
      'user_search_chunks',
      'group_messages',
      'group_members',
      'groups',
      'channel_posts',
      'channels',
      'chat_locks',
      'notes',
      'user_settings',
      'notifications',
      'messages',
      'story_replies',
      'story_reactions',
      'stories',
      'comment_reactions',
      'comments',
      'post_reactions',
      'posts',
      'follows',
      'otp_codes',
      'users'
    ];
    for (const tbl of tables) {
      try { db.exec(`DELETE FROM ${tbl}`); } catch {}
    }

    const uploadsDir = path.join(__dirname, '..', 'uploads');
    let deletedFiles = 0;
    if (fs.existsSync(uploadsDir)) {
      for (const f of fs.readdirSync(uploadsDir)) {
        if (f === '.gitkeep') continue;
        try {
          fs.rmSync(path.join(uploadsDir, f), { recursive: true, force: true });
          deletedFiles += 1;
        } catch {}
      }
    }

    const pgResult = await wipeAllAppDataFromPg();
    res.json({ ok: true, sqliteWiped: true, deletedUploadFiles: deletedFiles, ...pgResult });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to wipe database' });
  }
});

router.get('/admin/reports', requireAdminKey, (req, res) => {
  try {
    const reports = db.prepare(`
      SELECT r.*, u.username as reporter_username, u.name as reporter_name,
             p.content as post_content, p.media_url as post_media_url, pu.username as post_author_username
      FROM reports r
      LEFT JOIN users u ON u.id = r.reporter_id
      LEFT JOIN posts p ON r.target_type = 'post' AND p.id = r.target_id
      LEFT JOIN users pu ON pu.id = p.user_id
      ORDER BY CASE WHEN r.status = 'open' THEN 0 ELSE 1 END, r.created_at DESC
      LIMIT 50
    `).all();
    res.json({ reports });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to load reports' });
  }
});

router.post('/admin/reports/:id/resolve', requireAdminKey, (req, res) => {
  try {
    const report = db.prepare('SELECT * FROM reports WHERE id = ?').get(req.params.id);
    if (!report) return res.status(404).json({ error: 'Report not found' });
    const action = req.body?.action || 'dismiss';
    if (action === 'delete_post' && report.target_type === 'post') {
      const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(report.target_id);
      if (post) {
        require('../utils/helpers').archiveDeletedRecord(post.user_id, 'post', post, post.created_at);
        db.prepare('DELETE FROM posts WHERE id = ?').run(post.id);
        require('../utils/pgSync').deletePostFromPg?.(post.id);
      }
    }
    db.prepare('UPDATE reports SET status = ? WHERE id = ?').run(action === 'delete_post' ? 'removed' : 'dismissed', report.id);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to resolve report' });
  }
});

module.exports = { router, createAndSendOtp };
