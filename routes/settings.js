const express = require('express');
const bcrypt = require('bcryptjs');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { syncUserToPg } = require('../utils/pgSync');

const router = express.Router();

function getOrCreateSettings(userId) {
  let row = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId);
  if (!row) {
    db.prepare(`
      INSERT INTO user_settings (user_id, updated_at) VALUES (?, ?)
    `).run(userId, Date.now());
    row = db.prepare('SELECT * FROM user_settings WHERE user_id = ?').get(userId);
  }
  return {
    is_private: !!row.is_private,
    show_activity_status: !!row.show_activity_status,
    allow_story_replies: !!row.allow_story_replies,
    allow_sharing: !!row.allow_sharing,
    allow_tags: !!row.allow_tags,
    comment_audience: row.comment_audience || 'everyone',
    hidden_words: row.hidden_words || '',
    notif_likes: !!row.notif_likes,
    notif_comments: !!row.notif_comments,
    notif_follows: !!row.notif_follows,
    notif_messages: !!row.notif_messages,
    language: row.language || 'English',
    theme: row.theme || 'light',
    quiet_mode: !!row.quiet_mode,
    feed_weights: row.feed_weights
      ? JSON.parse(row.feed_weights)
      : { closeFriends: 50, following: 30, explore: 20 }
  };
}

function getRelations(userId) {
  const rows = db.prepare(`
    SELECT r.type, u.id, u.name, u.username, u.avatar
    FROM user_relations r
    JOIN users u ON u.id = r.target_id
    WHERE r.user_id = ?
    ORDER BY r.created_at DESC
  `).all(userId);

  return {
    closeFriends: rows.filter((r) => r.type === 'close_friend'),
    blocked: rows.filter((r) => r.type === 'blocked'),
    restricted: rows.filter((r) => r.type === 'restricted')
  };
}

router.get('/', authMiddleware, (req, res) => {
  const settings = getOrCreateSettings(req.userId);
  const relations = getRelations(req.userId);
  res.json({ settings, relations });
});

router.put('/', authMiddleware, (req, res) => {
  const current = getOrCreateSettings(req.userId);
  const next = {
    is_private: req.body.is_private !== undefined ? (req.body.is_private ? 1 : 0) : (current.is_private ? 1 : 0),
    show_activity_status: req.body.show_activity_status !== undefined ? (req.body.show_activity_status ? 1 : 0) : (current.show_activity_status ? 1 : 0),
    allow_story_replies: req.body.allow_story_replies !== undefined ? (req.body.allow_story_replies ? 1 : 0) : (current.allow_story_replies ? 1 : 0),
    allow_sharing: req.body.allow_sharing !== undefined ? (req.body.allow_sharing ? 1 : 0) : (current.allow_sharing ? 1 : 0),
    allow_tags: req.body.allow_tags !== undefined ? (req.body.allow_tags ? 1 : 0) : (current.allow_tags ? 1 : 0),
    comment_audience: req.body.comment_audience || current.comment_audience,
    hidden_words: req.body.hidden_words !== undefined ? String(req.body.hidden_words) : current.hidden_words,
    notif_likes: req.body.notif_likes !== undefined ? (req.body.notif_likes ? 1 : 0) : (current.notif_likes ? 1 : 0),
    notif_comments: req.body.notif_comments !== undefined ? (req.body.notif_comments ? 1 : 0) : (current.notif_comments ? 1 : 0),
    notif_follows: req.body.notif_follows !== undefined ? (req.body.notif_follows ? 1 : 0) : (current.notif_follows ? 1 : 0),
    notif_messages: req.body.notif_messages !== undefined ? (req.body.notif_messages ? 1 : 0) : (current.notif_messages ? 1 : 0),
    language: req.body.language || current.language,
    theme: ['light', 'dark', 'system'].includes(req.body.theme) ? req.body.theme : current.theme,
    quiet_mode: req.body.quiet_mode !== undefined ? (req.body.quiet_mode ? 1 : 0) : (current.quiet_mode ? 1 : 0),
    feed_weights: req.body.feed_weights ? JSON.stringify(req.body.feed_weights) : JSON.stringify(current.feed_weights)
  };

  db.prepare(`
    UPDATE user_settings SET
      is_private = ?, show_activity_status = ?, allow_story_replies = ?,
      allow_sharing = ?, allow_tags = ?, comment_audience = ?, hidden_words = ?,
      notif_likes = ?, notif_comments = ?, notif_follows = ?, notif_messages = ?,
      language = ?, theme = ?, quiet_mode = ?, feed_weights = ?, updated_at = ?
    WHERE user_id = ?
  `).run(
    next.is_private, next.show_activity_status, next.allow_story_replies,
    next.allow_sharing, next.allow_tags, next.comment_audience, next.hidden_words,
    next.notif_likes, next.notif_comments, next.notif_follows, next.notif_messages,
    next.language, next.theme, next.quiet_mode, next.feed_weights, Date.now(), req.userId
  );

  const settings = getOrCreateSettings(req.userId);
  const io = req.app.get('io');
  const onlineUsers = req.app.get('onlineUsers');
  const sockets = onlineUsers?.get(req.userId);
  if (io && sockets) {
    for (const sid of sockets) {
      io.to(sid).emit('settings:updated', settings);
    }
  }
  res.json({ settings });
});

router.post('/relations', authMiddleware, (req, res) => {
  const { targetId, type, action } = req.body;
  if (!['close_friend', 'blocked', 'restricted'].includes(type)) {
    return res.status(400).json({ error: 'Invalid relation type' });
  }
  if (!targetId || targetId === req.userId) {
    return res.status(400).json({ error: 'Invalid target user' });
  }

  if (action === 'remove') {
    db.prepare('DELETE FROM user_relations WHERE user_id = ? AND target_id = ? AND type = ?').run(
      req.userId, targetId, type
    );
  } else {
    db.prepare(`
      INSERT OR IGNORE INTO user_relations (user_id, target_id, type, created_at)
      VALUES (?, ?, ?, ?)
    `).run(req.userId, targetId, type, Date.now());
  }

  res.json({ relations: getRelations(req.userId) });
});

router.post('/password', authMiddleware, (req, res) => {
  const { currentPassword, newPassword } = req.body;
  if (!currentPassword || !newPassword || newPassword.length < 6) {
    return res.status(400).json({ error: 'Valid current password and new password (6+ chars) required' });
  }
  const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
  if (!user || !bcrypt.compareSync(currentPassword, user.password_hash)) {
    return res.status(401).json({ error: 'Current password is incorrect' });
  }
  const hash = bcrypt.hashSync(newPassword, 10);
  db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, req.userId);
  const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
  syncUserToPg(updated);
  res.json({ ok: true, message: 'Password updated successfully' });
});

module.exports = { router, getOrCreateSettings };
