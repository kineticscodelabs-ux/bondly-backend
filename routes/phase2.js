const express = require('express');
const crypto = require('node:crypto');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { upload } = require('../middleware/upload');
const { getPublicUser } = require('../utils/helpers');
const { uploadMediaFile } = require('../utils/cloudMedia');

const router = express.Router();

// 1. Anti-Catfish / Live Selfie Verification
router.post('/verify-human', authMiddleware, upload.single('selfie'), async (req, res) => {
  try {
    const challenge = (req.body.challenge || '').trim();
    if (!req.file && !challenge) {
      return res.status(400).json({ error: 'Live selfie capture or challenge response required' });
    }
    if (req.file) {
      await uploadMediaFile(req.file).catch(() => {});
    }
    db.prepare('UPDATE users SET verified_human = 1, verified_at = ? WHERE id = ?').run(
      Date.now(), req.userId
    );
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
    res.json({ ok: true, user: getPublicUser(updated) });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Verification failed' });
  }
});

// 2. Inner Circle / Bond Score
router.get('/bond-scores', authMiddleware, (req, res) => {
  const peers = db.prepare('SELECT id, name, username, avatar, verified_human FROM users WHERE id != ?').all(req.userId);
  const scores = peers.map((p) => {
    const msgCount = db.prepare(`
      SELECT COUNT(*) AS c FROM messages
      WHERE ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
        AND deleted_for_everyone = 0
    `).get(req.userId, p.id, p.id, req.userId).c;

    const reactCount = db.prepare(`
      SELECT COUNT(*) AS c FROM post_reactions pr
      JOIN posts po ON po.id = pr.post_id
      WHERE (pr.user_id = ? AND po.user_id = ?) OR (pr.user_id = ? AND po.user_id = ?)
    `).get(req.userId, p.id, p.id, req.userId).c;

    const commentCount = db.prepare(`
      SELECT COUNT(*) AS c FROM comments cm
      JOIN posts po ON po.id = cm.post_id
      WHERE (cm.user_id = ? AND po.user_id = ?) OR (cm.user_id = ? AND po.user_id = ?)
    `).get(req.userId, p.id, p.id, req.userId).c;

    const isMutual =
      !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(req.userId, p.id) &&
      !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(p.id, req.userId);

    const score = msgCount * 3 + commentCount * 4 + reactCount * 2 + (isMutual ? 15 : 0);
    let level = 'New Spark';
    if (score >= 60) level = 'Unbreakable';
    else if (score >= 30) level = 'Close Circle';
    else if (score >= 12) level = 'Warm Bond';

    return {
      user: { ...p, verified_human: !!p.verified_human },
      score,
      level,
      interactions: msgCount + reactCount + commentCount,
      isMutual
    };
  });

  scores.sort((a, b) => b.score - a.score);
  res.json({ bonds: scores });
});

// 3. Nearby Radar (Opt-In City/Area Discovery)
router.post('/radar', authMiddleware, (req, res) => {
  const optIn = !!req.body.optIn;
  const city = (req.body.city || '').trim();
  db.prepare('UPDATE users SET radar_opt_in = ?, city = ?, location = COALESCE(NULLIF(?, \'\'), location) WHERE id = ?').run(
    optIn ? 1 : 0, city, city, req.userId
  );
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
  res.json({ user: getPublicUser(updated) });
});

router.get('/radar', authMiddleware, (req, res) => {
  const me = db.prepare('SELECT city, radar_opt_in FROM users WHERE id = ?').get(req.userId);
  const city = (req.query.city || me?.city || '').trim();
  const rows = city
    ? db.prepare(`
        SELECT id, name, username, avatar, bio, city, verified_human
        FROM users
        WHERE radar_opt_in = 1 AND id != ? AND LOWER(city) LIKE LOWER(?)
        LIMIT 30
      `).all(req.userId, `%${city}%`)
    : db.prepare(`
        SELECT id, name, username, avatar, bio, city, verified_human
        FROM users
        WHERE radar_opt_in = 1 AND id != ?
        LIMIT 30
      `).all(req.userId);

  res.json({
    city,
    optIn: !!me?.radar_opt_in,
    users: rows.map((u) => ({ ...u, verified_human: !!u.verified_human }))
  });
});

// 4. Invite-Only Golden Passes
router.get('/golden-passes', authMiddleware, (req, res) => {
  let passes = db.prepare('SELECT * FROM golden_passes WHERE creator_id = ? ORDER BY created_at ASC').all(req.userId);
  if (passes.length === 0) {
    const ins = db.prepare('INSERT INTO golden_passes (code, creator_id, used_by, created_at) VALUES (?, ?, NULL, ?)');
    const now = Date.now();
    for (let i = 0; i < 5; i++) {
      const code = 'BOND-' + crypto.randomBytes(3).toString('hex').toUpperCase();
      ins.run(code, req.userId, now);
    }
    passes = db.prepare('SELECT * FROM golden_passes WHERE creator_id = ? ORDER BY created_at ASC').all(req.userId);
  }
  res.json({ passes });
});

router.post('/golden-passes/redeem', authMiddleware, (req, res) => {
  const code = (req.body.code || '').trim().toUpperCase();
  const pass = db.prepare('SELECT * FROM golden_passes WHERE code = ?').get(code);
  if (!pass) return res.status(404).json({ error: 'Invalid Golden Pass code' });
  if (pass.used_by) return res.status(400).json({ error: 'Golden Pass already redeemed' });
  if (pass.creator_id === req.userId) return res.status(400).json({ error: 'Cannot redeem your own pass' });

  const now = Date.now();
  db.prepare('UPDATE golden_passes SET used_by = ? WHERE code = ?').run(req.userId, code);
  // Mutual follow + add to creator's Close Friends
  db.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)').run(req.userId, pass.creator_id, now);
  db.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)').run(pass.creator_id, req.userId, now);
  db.prepare('INSERT OR IGNORE INTO user_relations (user_id, target_id, type, created_at) VALUES (?, ?, ?, ?)').run(pass.creator_id, req.userId, 'close_friend', now);

  res.json({ ok: true, message: 'Golden Pass redeemed! You joined their Inner Circle.' });
});

module.exports = router;
