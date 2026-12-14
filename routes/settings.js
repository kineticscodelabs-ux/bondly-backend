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
    restricted: rows.filter((r) => r.type === 'restricted'),
    hideStory: rows.filter((r) => r.type === 'hide_story')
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
  if (!['close_friend', 'blocked', 'restricted', 'hide_story'].includes(type)) {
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

router.get('/export-all-data', authMiddleware, (req, res) => {
  try {
    const uid = req.userId;
    const account = db.prepare(`
      SELECT id, name, username, email, phone, telegram_chat_id, bio, location, website, gender,
             verified_human, radar_opt_in, city, avatar, cover, two_fa_enabled, two_fa_channel, created_at
      FROM users WHERE id = ?
    `).get(uid);
    if (!account) return res.status(404).json({ error: 'User not found' });

    const safeAll = (sql, ...params) => {
      try { return db.prepare(sql).all(...params); } catch { return []; }
    };
    const safeGet = (sql, ...params) => {
      try { return db.prepare(sql).get(...params) || null; } catch { return null; }
    };

    const deletedRows = safeAll(
      'SELECT * FROM deleted_data_archive WHERE user_id = ? ORDER BY original_created_at ASC, deleted_at ASC',
      uid
    ).map((row) => {
      let parsed = row.payload;
      try { parsed = JSON.parse(row.payload); } catch {}
      return {
        archive_id: row.id,
        entity_type: row.entity_type,
        original_id: row.original_id,
        original_created_at: row.original_created_at,
        deleted_at: row.deleted_at,
        data: parsed
      };
    });

    const deletedByType = (types) => deletedRows.filter((r) => types.includes(r.entity_type));

    const payload = {
      exportedAt: new Date().toISOString(),
      platform: 'Bondly',
      note: 'Complete chronological account data archive (first to last, including deleted and unsent items).',
      account,
      settings: getOrCreateSettings(uid),
      connections: {
        followers: safeAll(
          'SELECT f.follower_id, u.username, u.name, f.created_at FROM follows f LEFT JOIN users u ON u.id = f.follower_id WHERE f.following_id = ? ORDER BY f.created_at ASC',
          uid
        ),
        following: safeAll(
          'SELECT f.following_id, u.username, u.name, f.created_at FROM follows f LEFT JOIN users u ON u.id = f.following_id WHERE f.follower_id = ? ORDER BY f.created_at ASC',
          uid
        ),
        relations: safeAll('SELECT target_id, type, created_at FROM user_relations WHERE user_id = ? ORDER BY created_at ASC', uid)
      },
      posts: {
        active: safeAll('SELECT * FROM posts WHERE user_id = ? ORDER BY created_at ASC', uid),
        deleted: deletedByType(['post'])
      },
      comments: {
        active: safeAll('SELECT * FROM comments WHERE user_id = ? ORDER BY created_at ASC', uid),
        deleted: deletedByType(['comment'])
      },
      stories: {
        active: safeAll('SELECT * FROM stories WHERE user_id = ? ORDER BY created_at ASC', uid),
        deleted: deletedByType(['story'])
      },
      directMessagesAndMyChat: {
        allStoredIncludingCleared: safeAll(
          'SELECT * FROM messages WHERE sender_id = ? OR receiver_id = ? ORDER BY created_at ASC',
          uid,
          uid
        ),
        unsentAndDeletedForEveryone: deletedByType(['message_unsent', 'message_deleted_for_everyone', 'message'])
      },
      notes: {
        active: safeAll('SELECT * FROM notes WHERE user_id = ? ORDER BY created_at ASC', uid),
        deleted: deletedByType(['note'])
      },
      groups: {
        memberships: safeAll(
          'SELECT gm.group_id, g.name, gm.role, gm.joined_at FROM group_members gm LEFT JOIN groups g ON g.id = gm.group_id WHERE gm.user_id = ? ORDER BY gm.joined_at ASC',
          uid
        ),
        messagesSent: safeAll('SELECT * FROM group_messages WHERE sender_id = ? ORDER BY created_at ASC', uid)
      },
      reactions: {
        postReactions: safeAll('SELECT * FROM post_reactions WHERE user_id = ? ORDER BY created_at ASC', uid),
        commentReactions: safeAll('SELECT * FROM comment_reactions WHERE user_id = ?', uid),
        storyReactions: safeAll('SELECT * FROM story_reactions WHERE user_id = ? ORDER BY created_at ASC', uid),
        storyReplies: safeAll('SELECT * FROM story_replies WHERE user_id = ? ORDER BY created_at ASC', uid)
      },
      notifications: safeAll('SELECT * FROM notifications WHERE user_id = ? ORDER BY created_at ASC', uid),
      chatLocks: safeAll('SELECT peer_id, created_at FROM chat_locks WHERE user_id = ? ORDER BY created_at ASC', uid),
      channels: {
        created: safeAll('SELECT * FROM channels WHERE creator_id = ? ORDER BY created_at ASC', uid),
        posts: safeAll('SELECT * FROM channel_posts WHERE author_id = ? ORDER BY created_at ASC', uid)
      },
      events: safeAll('SELECT * FROM events WHERE creator_id = ? ORDER BY created_at ASC', uid),
      marketplaceItems: safeAll('SELECT * FROM marketplace_items WHERE seller_id = ? ORDER BY created_at ASC', uid),
      goldenPasses: safeAll('SELECT * FROM golden_passes WHERE creator_id = ? OR used_by = ? ORDER BY created_at ASC', uid, uid),
      liveStreams: safeAll('SELECT * FROM live_streams WHERE host_id = ? ORDER BY started_at ASC', uid),
      mlProfile: safeGet('SELECT * FROM user_ml_profiles WHERE user_id = ?', uid),
      telemetryEvents: safeAll('SELECT * FROM user_telemetry_events WHERE user_id = ? ORDER BY created_at ASC', uid),
      deletedArchiveAll: deletedRows
    };

    const dateTag = new Date().toISOString().slice(0, 10);
    const safeUser = (account.username || 'user').replace(/[^a-zA-Z0-9._-]/g, '_');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="bondly-all-data-${safeUser}-${dateTag}.json"`);
    res.send(JSON.stringify(payload, null, 2));
  } catch (err) {
    console.error('Export all data error:', err);
    res.status(500).json({ error: 'Failed to export user data' });
  }
});

module.exports = { router, getOrCreateSettings };
