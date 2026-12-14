const express = require('express');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { rankNotifications } = require('../utils/mlEngine');

const router = express.Router();

router.get('/', authMiddleware, (req, res) => {
  const rows = db.prepare(`
    SELECT n.*, u.name as actor_name, u.username as actor_username, u.avatar as actor_avatar
    FROM notifications n
    LEFT JOIN users u ON u.id = n.actor_id
    WHERE n.user_id = ?
    ORDER BY n.created_at DESC
    LIMIT 50
  `).all(req.userId);

  const notifications = rows.map((r) => ({
    id: r.id,
    user_id: r.user_id,
    actor_id: r.actor_id,
    type: r.type,
    entity_id: r.entity_id,
    message: r.message,
    is_read: r.is_read,
    created_at: r.created_at,
    actor: {
      id: r.actor_id,
      name: r.actor_name,
      username: r.actor_username,
      avatar: r.actor_avatar
    }
  }));

  let ranked = notifications;
  try {
    ranked = rankNotifications(req.userId, notifications);
  } catch {}
  const unreadCount = ranked.filter((n) => !n.is_read).length;
  res.json({ notifications: ranked, unreadCount });
});

router.put('/read-all', authMiddleware, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE user_id = ?').run(req.userId);
  res.json({ ok: true });
});

router.put('/:id/read', authMiddleware, (req, res) => {
  db.prepare('UPDATE notifications SET is_read = 1 WHERE id = ? AND user_id = ?').run(req.params.id, req.userId);
  res.json({ ok: true });
});

module.exports = router;
