const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { upload } = require('../middleware/upload');
const { createNotification } = require('../utils/helpers');
const { uploadMediaFile } = require('../utils/cloudMedia');

const router = express.Router();

router.get('/conversations', authMiddleware, (req, res) => {
  const users = db.prepare(`
    SELECT id, name, username, avatar, bio, location
    FROM users
    WHERE id != ?
    ORDER BY name ASC
  `).all(req.userId);

  const onlineUsers = req.app.get('onlineUsers');

  const conversations = users.map((u) => {
    const lastMessage = db.prepare(`
      SELECT * FROM messages
      WHERE (sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?)
      ORDER BY created_at DESC
      LIMIT 1
    `).get(req.userId, u.id, u.id, req.userId);

    const unreadCount = db.prepare(`
      SELECT COUNT(*) as c FROM messages
      WHERE sender_id = ? AND receiver_id = ? AND is_read = 0
    `).get(u.id, req.userId).c;

    return {
      user: {
        ...u,
        online: !!(onlineUsers?.get(u.id)?.size > 0)
      },
      lastMessage: lastMessage || null,
      unreadCount
    };
  });

  conversations.sort((a, b) => (b.lastMessage?.created_at || 0) - (a.lastMessage?.created_at || 0));
  res.json({ conversations });
});

router.get('/:userId', authMiddleware, (req, res) => {
  const peerId = req.params.userId;
  db.prepare(`
    UPDATE messages SET is_read = 1
    WHERE sender_id = ? AND receiver_id = ? AND is_read = 0
  `).run(peerId, req.userId);

  const messages = db.prepare(`
    SELECT m.*,
      rm.content as reply_content,
      rm.sender_id as reply_sender_id
    FROM messages m
    LEFT JOIN messages rm ON rm.id = m.reply_to_id
    WHERE (m.sender_id = ? AND m.receiver_id = ?) OR (m.sender_id = ? AND m.receiver_id = ?)
    ORDER BY m.created_at ASC
  `).all(req.userId, peerId, peerId, req.userId);

  res.json({ messages });
});

router.post('/:userId', authMiddleware, upload.single('media'), async (req, res) => {
  try {
    const peerId = req.params.userId;
    const content = (req.body.content || '').trim();
    const replyToId = req.body.replyToId || null;

    let mediaUrl = '';
    let mediaType = '';
    if (req.file) {
      const uploaded = await uploadMediaFile(req.file);
      mediaUrl = uploaded.url;
      mediaType = uploaded.mediaType;
    }

    if (!content && !mediaUrl) {
      return res.status(400).json({ error: 'Message cannot be empty' });
    }

  const id = uuidv4();
  const now = Date.now();
  db.prepare(`
    INSERT INTO messages (id, sender_id, receiver_id, content, media_url, media_type, reply_to_id, reaction, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, '', 0, ?)
  `).run(id, req.userId, peerId, content, mediaUrl, mediaType, replyToId, now);

  const message = db.prepare(`
    SELECT m.*,
      rm.content as reply_content,
      rm.sender_id as reply_sender_id
    FROM messages m
    LEFT JOIN messages rm ON rm.id = m.reply_to_id
    WHERE m.id = ?
  `).get(id);

  const io = req.app.get('io');
  const onlineUsers = req.app.get('onlineUsers');

  const peerSockets = onlineUsers?.get(peerId);
  if (io && peerSockets) {
    for (const sid of peerSockets) {
      io.to(sid).emit('message:new', message);
    }
  }

  const actor = db.prepare('SELECT name FROM users WHERE id = ?').get(req.userId);
  createNotification(io, onlineUsers, {
    userId: peerId,
    actorId: req.userId,
    type: 'message',
    entityId: req.userId,
    message: `${actor.name} sent you a message: "${(content || 'Media').slice(0, 40)}"`
  });

  res.status(201).json({ message });
  } catch (err) {
    console.error('Send message error:', err);
    res.status(500).json({ error: 'Failed to send message' });
  }
});

router.post('/:messageId/react', authMiddleware, (req, res) => {
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.messageId);
  if (!msg) return res.status(404).json({ error: 'Message not found' });

  const reaction = req.body.reaction || '❤️';
  const nextReaction = msg.reaction === reaction ? '' : reaction;
  db.prepare('UPDATE messages SET reaction = ? WHERE id = ?').run(nextReaction, msg.id);

  const io = req.app.get('io');
  const onlineUsers = req.app.get('onlineUsers');
  for (const uid of [msg.sender_id, msg.receiver_id]) {
    const sockets = onlineUsers?.get(uid);
    if (io && sockets) {
      for (const sid of sockets) {
        io.to(sid).emit('message:reaction', { messageId: msg.id, reaction: nextReaction });
      }
    }
  }

  res.json({ messageId: msg.id, reaction: nextReaction });
});

module.exports = router;
