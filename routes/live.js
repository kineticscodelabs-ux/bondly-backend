const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { rankLiveStreamsForUser } = require('../utils/mlEngine');

const router = express.Router();

router.get('/', authMiddleware, (req, res) => {
  const streams = db.prepare(`
    SELECT l.*, u.name AS host_name, u.username AS host_username, u.avatar AS host_avatar
    FROM live_streams l
    JOIN users u ON u.id = l.host_id
    WHERE l.is_active = 1
    ORDER BY l.started_at DESC
  `).all();
  res.json({ streams: rankLiveStreamsForUser(req.userId, streams) });
});

router.post('/start', authMiddleware, (req, res) => {
  const title = (req.body.title || '').trim() || 'Live on Bondly!';
  const audience = req.body.audience === 'close_friends' ? 'close_friends' : 'public';

  // End any previous active stream by this host
  db.prepare('UPDATE live_streams SET is_active = 0, ended_at = ? WHERE host_id = ? AND is_active = 1').run(
    Date.now(), req.userId
  );

  const id = uuidv4();
  const now = Date.now();
  db.prepare(`
    INSERT INTO live_streams (id, host_id, title, audience, is_active, viewer_count, started_at)
    VALUES (?, ?, ?, ?, 1, 1, ?)
  `).run(id, req.userId, title, audience, now);

  const stream = db.prepare(`
    SELECT l.*, u.name AS host_name, u.username AS host_username, u.avatar AS host_avatar
    FROM live_streams l
    JOIN users u ON u.id = l.host_id
    WHERE l.id = ?
  `).get(id);

  req.app.get('io')?.emit('live:started', stream);
  res.status(201).json({ stream });
});

router.post('/:id/end', authMiddleware, (req, res) => {
  const stream = db.prepare('SELECT * FROM live_streams WHERE id = ?').get(req.params.id);
  if (!stream) return res.status(404).json({ error: 'Stream not found' });
  if (stream.host_id !== req.userId) return res.status(403).json({ error: 'Only host can end stream' });

  db.prepare('UPDATE live_streams SET is_active = 0, ended_at = ? WHERE id = ?').run(Date.now(), stream.id);
  req.app.get('io')?.emit('live:ended', { streamId: stream.id });
  res.json({ ok: true });
});

module.exports = router;
