const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { authMiddleware, JWT_SECRET } = require('../middleware/auth');
const { getPublicUser } = require('../utils/helpers');
const { createAndSendOtp } = require('./messagingAuth');
const { syncUserToPg } = require('../utils/pgSync');

const router = express.Router();

router.post('/signup', (req, res) => {
  try {
    const { name, username, email, password } = req.body;
    if (!name || !username || !email || !password) {
      return res.status(400).json({ error: 'All fields are required' });
    }
    const cleanUsername = username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
    const cleanEmail = email.trim().toLowerCase();

    if (cleanUsername.length < 3) {
      return res.status(400).json({ error: 'Username must be at least 3 alphanumeric characters' });
    }
    if (!/^\S+@\S+\.\S+$/.test(cleanEmail)) {
      return res.status(400).json({ error: 'Valid email address is required' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters' });
    }

    const existing = db.prepare('SELECT id FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?').get(cleanEmail, cleanUsername);
    if (existing) {
      return res.status(409).json({ error: 'Email or username already exists' });
    }

    const id = uuidv4();
    const passwordHash = bcrypt.hashSync(password, 10);
    const avatar = `https://api.dicebear.com/9.x/avataaars/svg?seed=${encodeURIComponent(cleanUsername)}`;
    const cover = 'https://images.unsplash.com/photo-1557683316-973673baf926?w=1200&q=80';
    const now = Date.now();

    db.prepare(`
      INSERT INTO users (id, name, username, email, password_hash, avatar, cover, bio, location, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, name.trim(), cleanUsername, cleanEmail, passwordHash, avatar, cover, 'Hey there! I am using SocialSphere.', '', now);

    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    db.indexUserSearchChunks?.(user);
    syncUserToPg(user);
    const token = jwt.sign({ userId: id }, JWT_SECRET, { expiresIn: '7d' });

    res.status(201).json({ token, user: getPublicUser(user) });
  } catch (err) {
    console.error('Signup error:', err);
    res.status(500).json({ error: 'Server error during signup' });
  }
});

router.post('/login', async (req, res) => {
  try {
    const { identifier, password, trustedDeviceToken, trustedDeviceTokens } = req.body;
    if (!identifier || !password) {
      return res.status(400).json({ error: 'Email/username and password are required' });
    }
    const clean = identifier.trim().toLowerCase();
    const user = db.prepare('SELECT * FROM users WHERE LOWER(email) = ? OR LOWER(username) = ?').get(clean, clean);
    if (!user || !bcrypt.compareSync(password, user.password_hash)) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    let isTrustedDevice = false;
    const candidateTokens = [
      ...(trustedDeviceToken ? [trustedDeviceToken] : []),
      ...(Array.isArray(trustedDeviceTokens) ? trustedDeviceTokens : [])
    ];
    for (const dt of candidateTokens) {
      try {
        const decoded = jwt.verify(dt, JWT_SECRET);
        if (decoded?.purpose === 'trusted_device' && decoded?.userId === user.id) {
          isTrustedDevice = true;
          break;
        }
      } catch {}
    }

    if (user.two_fa_enabled && !isTrustedDevice) {
      const channel = user.two_fa_channel || 'whatsapp';
      const target = channel === 'telegram' ? user.telegram_chat_id : user.phone;
      if (target) {
        const otpRes = await createAndSendOtp({
          channel,
          target,
          purpose: '2fa',
          userId: user.id
        });
        return res.json({
          requires2FA: true,
          userId: user.id,
          channel,
          deliveryMode: otpRes.mode,
          message: `2FA code sent via ${channel}`
        });
      }
    }

    const token = jwt.sign({ userId: user.id }, JWT_SECRET, { expiresIn: '7d' });
    res.json({ token, user: getPublicUser(user) });
  } catch (err) {
    console.error('Login error:', err);
    res.status(500).json({ error: 'Server error during login' });
  }
});

router.get('/me', authMiddleware, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ user: getPublicUser(user) });
});

module.exports = router;
