const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { uploadAny } = require('../middleware/upload');
const { createNotification, archiveDeletedRecord } = require('../utils/helpers');
const { uploadMediaFile } = require('../utils/cloudMedia');
const { sendWhatsAppMessage, sendTelegramMessage } = require('../utils/messagingOtp');
const { deleteMessageFromPg, syncMessageToPg, clearChatInPg } = require('../utils/pgSync');

const router = express.Router();

function emitToPair(req, uid1, uid2, event, payload) {
  const io = req.app.get('io');
  const onlineUsers = req.app.get('onlineUsers');
  if (!io || !onlineUsers) return;
  for (const uid of new Set([uid1, uid2])) {
    const sockets = onlineUsers.get(uid);
    if (sockets) {
      for (const sid of sockets) {
        io.to(sid).emit(event, payload);
      }
    }
  }
}

router.get('/conversations', authMiddleware, (req, res) => {
  const users = db.prepare(`
    SELECT u.id, u.name, u.username, u.avatar, u.bio, u.location, u.last_seen,
           COALESCE(us.show_activity_status, 1) as show_activity_status
    FROM users u
    LEFT JOIN user_settings us ON us.user_id = u.id
    WHERE u.id != ?
    ORDER BY u.name ASC
  `).all(req.userId);

  const onlineUsers = req.app.get('onlineUsers');

  const conversations = users.map((u) => {
    const lastMessage = db.prepare(`
      SELECT * FROM messages
      WHERE (
        (sender_id = ? AND receiver_id = ? AND deleted_for_sender = 0)
        OR (sender_id = ? AND receiver_id = ? AND deleted_for_receiver = 0)
      )
      ORDER BY created_at DESC
      LIMIT 1
    `).get(req.userId, u.id, u.id, req.userId);

    const unreadCount = db.prepare(`
      SELECT COUNT(*) as c FROM messages
      WHERE sender_id = ? AND receiver_id = ? AND is_read = 0 AND deleted_for_receiver = 0
    `).get(u.id, req.userId).c;

    return {
      user: {
        id: u.id,
        name: u.name,
        username: u.username,
        avatar: u.avatar,
        bio: u.bio,
        location: u.location,
        online: u.show_activity_status ? !!(onlineUsers?.get(u.id)?.size > 0) : false,
        last_seen: u.show_activity_status ? (u.last_seen || 0) : 0
      },
      lastMessage: lastMessage || null,
      unreadCount
    };
  });

  const lockedSet = new Set(
    db.prepare('SELECT peer_id FROM chat_locks WHERE user_id = ?').all(req.userId).map((r) => r.peer_id)
  );
  const unlockedParam = (req.query.unlocked || '').split(',').filter(Boolean);
  const unlockedSet = new Set(unlockedParam);

  conversations.sort((a, b) => (b.lastMessage?.created_at || 0) - (a.lastMessage?.created_at || 0));
  const visible = conversations.filter((c) => !lockedSet.has(c.user.id) || unlockedSet.has(c.user.id));
  res.json({ conversations: visible, hasLockedChats: lockedSet.size > 0 });
});

router.get('/:userId', authMiddleware, (req, res) => {
  const peerId = req.params.userId;
  const markRes = db.prepare(`
    UPDATE messages SET is_read = 1
    WHERE sender_id = ? AND receiver_id = ? AND is_read = 0
  `).run(peerId, req.userId);
  if (markRes.changes > 0) {
    emitToPair(req, req.userId, peerId, 'message:read', { by: req.userId, peerId });
  }

  const messages = db.prepare(`
    SELECT m.*,
      rm.content as reply_content,
      rm.sender_id as reply_sender_id
    FROM messages m
    LEFT JOIN messages rm ON rm.id = m.reply_to_id
    WHERE (
      (m.sender_id = ? AND m.receiver_id = ? AND m.deleted_for_sender = 0)
      OR (m.sender_id = ? AND m.receiver_id = ? AND m.deleted_for_receiver = 0)
    )
    ORDER BY m.created_at ASC
  `).all(req.userId, peerId, peerId, req.userId);

  res.json({ messages });
});

router.post('/:userId', authMiddleware, uploadAny.single('media'), async (req, res) => {
  try {
    const peerId = req.params.userId;
    let content = (req.body.content || '').trim();
    const replyToId = req.body.replyToId || null;

    let mediaUrl = '';
    let mediaType = '';
    if (req.file) {
      const uploaded = await uploadMediaFile(req.file);
      mediaUrl = uploaded.url;
      mediaType = uploaded.mediaType;
      if (mediaType === 'file' && !content && req.file.originalname) {
        content = req.file.originalname;
      }
    } else if (
      req.body.mediaUrl &&
      /^(\/api\/phase3\/telegram-file\/[A-Za-z0-9_-]+|https?:\/\/)/i.test(String(req.body.mediaUrl).trim())
    ) {
      mediaUrl = String(req.body.mediaUrl).trim();
      mediaType = req.body.mediaType || 'image';
    }

    if (!content && !mediaUrl) {
      return res.status(400).json({ error: 'Message cannot be empty' });
    }

    const id = uuidv4();
    const now = Date.now();
    const isVanish = req.body.isVanish === 'true' || req.body.isVanish === true ? 1 : 0;
    const viewOnce = req.body.viewOnce === 'true' || req.body.viewOnce === true ? 1 : 0;
    db.prepare(`
      INSERT INTO messages (id, sender_id, receiver_id, content, media_url, media_type, reply_to_id, reaction, is_vanish, view_once, is_read, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, 0, ?)
    `).run(id, req.userId, peerId, content, mediaUrl, mediaType, replyToId, isVanish, viewOnce, now);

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
    const actorName = actor?.name || 'Someone';

    if (peerId !== req.userId) {
      try {
        createNotification(io, onlineUsers, {
          userId: peerId,
          actorId: req.userId,
          type: 'message',
          entityId: req.userId,
          message: `${actorName} sent you a message: "${(content || 'Media').slice(0, 40)}"`
        });
      } catch (notifErr) {
        console.error('Message notification error:', notifErr);
      }

      // Smart Offline Digest Alert if peer is offline and has Close Friend relation
      try {
        if (!peerSockets || peerSockets.size === 0) {
          const isCloseFriend = db.prepare(`SELECT 1 FROM user_relations WHERE user_id = ? AND target_id = ? AND type = 'close_friend'`).get(peerId, req.userId);
          const peer = db.prepare('SELECT phone, telegram_chat_id FROM users WHERE id = ?').get(peerId);
          if (isCloseFriend && peer) {
            const alertTxt = `Bondly Alert: ${actorName} sent you a message while you were offline.`;
            if (peer.telegram_chat_id && typeof sendTelegramMessage === 'function') {
              sendTelegramMessage(peer.telegram_chat_id, alertTxt).catch(() => {});
            } else if (peer.phone && typeof sendWhatsAppMessage === 'function') {
              sendWhatsAppMessage(peer.phone, alertTxt).catch(() => {});
            }
          }
        }
      } catch (alertErr) {
        console.error('Offline alert error:', alertErr);
      }
    }

    res.status(201).json({ message });
  } catch (err) {
    console.error('Send message error:', err);
    res.status(500).json({ error: err?.message || 'Failed to send message' });
  }
});

// Edit a sent message
router.put('/:messageId', authMiddleware, (req, res) => {
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.messageId);
  if (!msg) return res.status(404).json({ error: 'Message not found' });
  if (msg.sender_id !== req.userId) return res.status(403).json({ error: 'Only sender can edit' });
  if (msg.deleted_for_everyone) return res.status(400).json({ error: 'Cannot edit deleted message' });

  const content = (req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Message cannot be empty' });

  const editedAt = Date.now();
  db.prepare('UPDATE messages SET content = ?, edited_at = ? WHERE id = ?').run(content, editedAt, msg.id);

  const updated = db.prepare(`
    SELECT m.*, rm.content as reply_content, rm.sender_id as reply_sender_id
    FROM messages m LEFT JOIN messages rm ON rm.id = m.reply_to_id
    WHERE m.id = ?
  `).get(msg.id);

  emitToPair(req, msg.sender_id, msg.receiver_id, 'message:updated', updated);
  res.json({ message: updated });
});

// Forward a message to another user
router.post('/:messageId/forward', authMiddleware, (req, res) => {
  const orig = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.messageId);
  if (!orig || orig.deleted_for_everyone) {
    return res.status(404).json({ error: 'Message not available to forward' });
  }
  const targetUserId = req.body.targetUserId;
  if (!targetUserId) return res.status(400).json({ error: 'Target user required' });

  const id = uuidv4();
  const now = Date.now();
  db.prepare(`
    INSERT INTO messages (id, sender_id, receiver_id, content, media_url, media_type, reply_to_id, reaction, is_forwarded, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, NULL, '', 1, 0, ?)
  `).run(id, req.userId, targetUserId, orig.content || '', orig.media_url || '', orig.media_type || '', now);

  const forwarded = db.prepare(`
    SELECT m.*, rm.content as reply_content, rm.sender_id as reply_sender_id
    FROM messages m LEFT JOIN messages rm ON rm.id = m.reply_to_id
    WHERE m.id = ?
  `).get(id);

  const io = req.app.get('io');
  const onlineUsers = req.app.get('onlineUsers');
  const targetSockets = onlineUsers?.get(targetUserId);
  if (io && targetSockets) {
    for (const sid of targetSockets) {
      io.to(sid).emit('message:new', forwarded);
    }
  }

  res.status(201).json({ message: forwarded });
});

// Clear vanish messages on chat exit
router.post('/vanish/clear/:userId', authMiddleware, (req, res) => {
  const peerId = req.params.userId;
  db.prepare(`
    DELETE FROM messages
    WHERE is_vanish = 1
      AND ((sender_id = ? AND receiver_id = ?) OR (sender_id = ? AND receiver_id = ?))
  `).run(req.userId, peerId, peerId, req.userId);
  emitToPair(req, req.userId, peerId, 'message:vanish_cleared', { by: req.userId });
  res.json({ ok: true });
});

// Clear entire chat for current user only
router.delete('/clear/:userId', authMiddleware, (req, res) => {
  const peerId = req.params.userId;
  db.prepare(`
    UPDATE messages SET deleted_for_sender = 1
    WHERE sender_id = ? AND receiver_id = ?
  `).run(req.userId, peerId);
  db.prepare(`
    UPDATE messages SET deleted_for_receiver = 1
    WHERE sender_id = ? AND receiver_id = ?
  `).run(peerId, req.userId);
  clearChatInPg(req.userId, peerId);

  res.json({ ok: true });
});

// Delete for me | Delete for everyone | Unsend
router.delete('/:messageId', authMiddleware, (req, res) => {
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.messageId);
  if (!msg) return res.status(404).json({ error: 'Message not found' });
  if (msg.sender_id !== req.userId && msg.receiver_id !== req.userId) {
    return res.status(403).json({ error: 'Not authorized' });
  }

  const mode = req.query.mode || 'me';

  if (mode === 'me') {
    if (msg.sender_id === req.userId) {
      db.prepare('UPDATE messages SET deleted_for_sender = 1 WHERE id = ?').run(msg.id);
    } else {
      db.prepare('UPDATE messages SET deleted_for_receiver = 1 WHERE id = ?').run(msg.id);
    }
    const updatedMe = db.prepare('SELECT * FROM messages WHERE id = ?').get(msg.id);
    syncMessageToPg(updatedMe);
    return res.json({ ok: true, mode: 'me', messageId: msg.id });
  }

  if (msg.sender_id !== req.userId) {
    return res.status(403).json({ error: 'Only sender can unsend or delete for everyone' });
  }

  if (mode === 'unsend') {
    archiveDeletedRecord(msg.sender_id, 'message_unsent', msg, msg.created_at);
    if (msg.receiver_id && msg.receiver_id !== msg.sender_id) {
      archiveDeletedRecord(msg.receiver_id, 'message_unsent', msg, msg.created_at);
    }
    db.prepare('DELETE FROM messages WHERE id = ?').run(msg.id);
    deleteMessageFromPg(msg.id);
    emitToPair(req, msg.sender_id, msg.receiver_id, 'message:deleted', { messageId: msg.id });
    return res.json({ ok: true, mode: 'unsend', messageId: msg.id });
  }

  // mode === 'everyone'
  archiveDeletedRecord(msg.sender_id, 'message_deleted_for_everyone', msg, msg.created_at);
  if (msg.receiver_id && msg.receiver_id !== msg.sender_id) {
    archiveDeletedRecord(msg.receiver_id, 'message_deleted_for_everyone', msg, msg.created_at);
  }
  db.prepare(`
    UPDATE messages SET deleted_for_everyone = 1, content = '', media_url = '', media_type = '', reaction = ''
    WHERE id = ?
  `).run(msg.id);

  const updated = db.prepare('SELECT * FROM messages WHERE id = ?').get(msg.id);
  syncMessageToPg(updated);
  emitToPair(req, msg.sender_id, msg.receiver_id, 'message:updated', updated);
  res.json({ ok: true, mode: 'everyone', message: updated });
});

router.post('/:messageId/react', authMiddleware, (req, res) => {
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.messageId);
  if (!msg) return res.status(404).json({ error: 'Message not found' });

  const reaction = req.body.reaction || '❤️';
  const nextReaction = msg.reaction === reaction ? '' : reaction;
  db.prepare('UPDATE messages SET reaction = ? WHERE id = ?').run(nextReaction, msg.id);

  emitToPair(req, msg.sender_id, msg.receiver_id, 'message:reaction', { messageId: msg.id, reaction: nextReaction });
  res.json({ messageId: msg.id, reaction: nextReaction });
});

router.post('/:userId/call-log', authMiddleware, (req, res) => {
  try {
    const peerId = req.params.userId;
    if (!peerId) return res.status(400).json({ error: 'Peer user required' });

    const payload = {
      callType: req.body?.callType === 'video' ? 'video' : 'audio',
      outcome: ['completed', 'missed', 'declined'].includes(req.body?.outcome) ? req.body.outcome : 'completed',
      startedAt: Number(req.body?.startedAt) || Date.now(),
      endedAt: Number(req.body?.endedAt) || Date.now(),
      durationSec: Math.max(0, Number(req.body?.durationSec) || 0),
      bytesUsed: Math.max(0, Number(req.body?.bytesUsed) || 0)
    };

    const id = uuidv4();
    const now = Date.now();
    const content = JSON.stringify(payload);
    db.prepare(`
      INSERT INTO messages (id, sender_id, receiver_id, content, media_url, media_type, is_read, created_at)
      VALUES (?, ?, ?, ?, '', 'call_log', 0, ?)
    `).run(id, req.userId, peerId, content, now);

    const message = db.prepare('SELECT * FROM messages WHERE id = ?').get(id);
    syncMessageToPg(message);
    emitToPair(req, req.userId, peerId, 'message:new', message);
    res.status(201).json({ message });
  } catch (err) {
    console.error('Call log error:', err);
    res.status(500).json({ error: 'Failed to save call log' });
  }
});

module.exports = router;
