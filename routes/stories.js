const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { upload } = require('../middleware/upload');
const { createNotification, archiveDeletedRecord, canViewByAudience } = require('../utils/helpers');
const { uploadMediaFile } = require('../utils/cloudMedia');
const { deleteStoryFromPg } = require('../utils/pgSync');

const router = express.Router();

router.get('/', authMiddleware, (req, res) => {
  const now = Date.now();
  const rows = db.prepare(`
    SELECT s.*, u.name as author_name, u.username as author_username, u.avatar as author_avatar
    FROM stories s
    JOIN users u ON u.id = s.user_id
    WHERE s.expires_at > ? AND COALESCE(s.is_archived, 0) = 0
    ORDER BY s.created_at ASC
  `).all(now);

  const hideStoryOwners = new Set(
    db.prepare(`SELECT user_id FROM user_relations WHERE target_id = ? AND type = 'hide_story'`).all(req.userId).map((r) => r.user_id)
  );
  const grouped = {};
  const seenStoryKeys = new Set();
  for (const s of rows) {
    if (hideStoryOwners.has(s.user_id)) continue;
    if (!canViewByAudience(req.userId, s.user_id, s.audience, s.audience_users)) continue;
    const dedupKey = `${s.user_id}:${s.text_content || ''}:${s.media_url || ''}`;
    if (seenStoryKeys.has(dedupKey)) continue;
    seenStoryKeys.add(dedupKey);

    const reactions = db.prepare(`
      SELECT sr.*, u.name, u.avatar FROM story_reactions sr
      JOIN users u ON u.id = sr.user_id
      WHERE sr.story_id = ?
    `).all(s.id);

    const replies = db.prepare(`
      SELECT sr.*, u.name, u.avatar FROM story_replies sr
      JOIN users u ON u.id = sr.user_id
      WHERE sr.story_id = ?
      ORDER BY sr.created_at ASC
    `).all(s.id);

    const storyObj = {
      id: s.id,
      user_id: s.user_id,
      media_url: s.media_url,
      media_type: s.media_type,
      text_content: s.text_content,
      bg_color: s.bg_color,
      audience: s.audience || 'public',
      sticker_poll_q: s.sticker_poll_q || '',
      sticker_poll_opts: s.sticker_poll_opts ? JSON.parse(s.sticker_poll_opts) : [],
      sticker_poll_votes: s.sticker_poll_votes ? JSON.parse(s.sticker_poll_votes) : {},
      countdown_label: s.countdown_label || '',
      countdown_at: s.countdown_at || null,
      link_url: s.link_url || '',
      music: s.music_json ? (() => { try { return JSON.parse(s.music_json); } catch { return null; } })() : null,
      layout: s.layout_json ? (() => { try { return JSON.parse(s.layout_json); } catch { return null; } })() : null,
      created_at: s.created_at,
      expires_at: s.expires_at,
      reactions,
      replies
    };

    if (!grouped[s.user_id]) {
      grouped[s.user_id] = {
        user: {
          id: s.user_id,
          name: s.author_name,
          username: s.author_username,
          avatar: s.author_avatar
        },
        stories: []
      };
    }
    grouped[s.user_id].stories.push(storyObj);
  }

  res.json({ storyGroups: Object.values(grouped) });
});

router.post('/', authMiddleware, upload.single('media'), async (req, res) => {
  try {
    const textContent = (req.body.textContent || '').trim();
    const bgColor = req.body.bgColor || 'linear-gradient(135deg, #6366f1, #ec4899)';
    let mediaUrl = '';
    let mediaType = 'text';

    if (req.file) {
      const uploaded = await uploadMediaFile(req.file);
      mediaUrl = uploaded.url;
      mediaType = uploaded.mediaType;
    }

    if (mediaType === 'text' && !textContent) {
      return res.status(400).json({ error: 'Story needs text or media' });
    }

    const id = uuidv4();
    const now = Date.now();
    const expiresAt = now + 24 * 60 * 60 * 1000;
    const validAudiences = ['public', 'followers', 'close_friends', 'exclude', 'only'];
    const audience = validAudiences.includes(req.body.audience) ? req.body.audience : 'public';
    let audienceUsers = '[]';
    try {
      const parsedAud = typeof req.body.audienceUsers === 'string' ? JSON.parse(req.body.audienceUsers) : req.body.audienceUsers;
      if (Array.isArray(parsedAud)) audienceUsers = JSON.stringify(parsedAud.filter(Boolean));
    } catch {}
    const stickerPollQ = (req.body.stickerPollQ || '').trim();
    const stickerPollOpts = req.body.stickerPollOpts
      ? JSON.stringify(String(req.body.stickerPollOpts).split(',').map((s) => s.trim()).filter(Boolean))
      : '';
    const countdownLabel = (req.body.countdownLabel || '').trim();
    const countdownAt = req.body.countdownAt ? Number(req.body.countdownAt) : null;
    const linkUrl = (req.body.linkUrl || '').trim();
    const musicJson = req.body.music
      ? (typeof req.body.music === 'string' ? req.body.music : JSON.stringify(req.body.music))
      : '';
    const layoutJson = req.body.layout
      ? (typeof req.body.layout === 'string' ? req.body.layout : JSON.stringify(req.body.layout))
      : '';

    db.prepare(`
      INSERT INTO stories (id, user_id, media_url, media_type, text_content, bg_color, audience, audience_users, sticker_poll_q, sticker_poll_opts, sticker_poll_votes, countdown_label, countdown_at, link_url, music_json, layout_json, created_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, ?)
    `).run(id, req.userId, mediaUrl, mediaType, textContent, bgColor, audience, audienceUsers, stickerPollQ, stickerPollOpts, countdownLabel, countdownAt, linkUrl, musicJson, layoutJson, now, expiresAt);

    req.app.get('io')?.emit('story:new', { id, userId: req.userId });
    res.status(201).json({ id });
  } catch (err) {
    console.error('Create story error:', err);
    res.status(500).json({ error: 'Failed to upload story' });
  }
});

router.get('/archived', authMiddleware, (req, res) => {
  try {
    const now = Date.now();
    const rows = db.prepare(`
      SELECT * FROM stories
      WHERE user_id = ? AND (COALESCE(is_archived, 0) = 1 OR expires_at <= ?)
      ORDER BY created_at DESC
    `).all(req.userId, now);
    const stories = rows.map((s) => {
      const reactions = db.prepare(`
        SELECT sr.*, u.name, u.username, u.avatar FROM story_reactions sr
        JOIN users u ON u.id = sr.user_id
        WHERE sr.story_id = ?
        ORDER BY sr.created_at DESC
      `).all(s.id);
      const replies = db.prepare(`
        SELECT sr.*, u.name, u.username, u.avatar FROM story_replies sr
        JOIN users u ON u.id = sr.user_id
        WHERE sr.story_id = ?
        ORDER BY sr.created_at ASC
      `).all(s.id);
      return {
        ...s,
        sticker_poll_opts: s.sticker_poll_opts ? (() => { try { return JSON.parse(s.sticker_poll_opts); } catch { return []; } })() : [],
        sticker_poll_votes: s.sticker_poll_votes ? (() => { try { return JSON.parse(s.sticker_poll_votes); } catch { return {}; } })() : {},
        music: s.music_json ? (() => { try { return JSON.parse(s.music_json); } catch { return null; } })() : null,
        layout: s.layout_json ? (() => { try { return JSON.parse(s.layout_json); } catch { return null; } })() : null,
        reactions,
        replies
      };
    });
    res.json({ stories });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to load archived stories' });
  }
});

router.post('/:id/archive', authMiddleware, (req, res) => {
  const story = db.prepare('SELECT * FROM stories WHERE id = ?').get(req.params.id);
  if (!story) return res.status(404).json({ error: 'Story not found' });
  if (story.user_id !== req.userId) return res.status(403).json({ error: 'Not authorized' });
  const nextArchived = story.is_archived ? 0 : 1;
  db.prepare('UPDATE stories SET is_archived = ? WHERE id = ?').run(nextArchived, story.id);
  const updated = db.prepare('SELECT * FROM stories WHERE id = ?').get(story.id);
  res.json({ archived: !!nextArchived, story: updated });
});

router.delete('/:id', authMiddleware, (req, res) => {
  const story = db.prepare('SELECT * FROM stories WHERE id = ?').get(req.params.id);
  if (!story) return res.status(404).json({ error: 'Story not found' });
  if (story.user_id !== req.userId) return res.status(403).json({ error: 'Not authorized' });

  archiveDeletedRecord(story.user_id, 'story', story, story.created_at);
  db.prepare('DELETE FROM stories WHERE id = ?').run(story.id);
  deleteStoryFromPg(story.id);
  res.json({ deletedId: story.id });
});

router.post('/:id/react', authMiddleware, (req, res) => {
  const story = db.prepare('SELECT * FROM stories WHERE id = ?').get(req.params.id);
  if (!story) return res.status(404).json({ error: 'Story not found' });

  const type = req.body.type || '❤️';
  const id = uuidv4();
  db.prepare('INSERT INTO story_reactions (id, story_id, user_id, type, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id, story.id, req.userId, type, Date.now()
  );

  try {
    const actor = db.prepare('SELECT name FROM users WHERE id = ?').get(req.userId);
    createNotification(req.app.get('io'), req.app.get('onlineUsers'), {
      userId: story.user_id,
      actorId: req.userId,
      type: 'story_reaction',
      entityId: story.id,
      message: `${actor?.name || 'Someone'} reacted ${type} to your story`
    });
  } catch {}

  res.status(201).json({ ok: true, type });
});

router.post('/:id/reply', authMiddleware, (req, res) => {
  const story = db.prepare('SELECT * FROM stories WHERE id = ?').get(req.params.id);
  if (!story) return res.status(404).json({ error: 'Story not found' });

  const content = (req.body.content || '').trim();
  if (!content) return res.status(400).json({ error: 'Reply cannot be empty' });

  const now = Date.now();
  db.prepare('INSERT INTO story_replies (id, story_id, user_id, content, created_at) VALUES (?, ?, ?, ?, ?)').run(
    uuidv4(), story.id, req.userId, content, now
  );

  // Also send as a direct message if replying to someone else's story
  if (story.user_id !== req.userId) {
    const msgId = uuidv4();
    const formattedMsg = `Replied to your story: "${content}"`;
    db.prepare(`
      INSERT INTO messages (id, sender_id, receiver_id, content, media_url, media_type, reply_to_id, reaction, is_read, created_at)
      VALUES (?, ?, ?, ?, '', '', NULL, '', 0, ?)
    `).run(msgId, req.userId, story.user_id, formattedMsg, now);

    const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(msgId);
    const io = req.app.get('io');
    const onlineUsers = req.app.get('onlineUsers');
    const targetSockets = onlineUsers?.get(story.user_id);
    if (io && targetSockets) {
      for (const sid of targetSockets) {
        io.to(sid).emit('message:new', msg);
      }
    }

    try {
      const actor = db.prepare('SELECT name FROM users WHERE id = ?').get(req.userId);
      createNotification(io, onlineUsers, {
        userId: story.user_id,
        actorId: req.userId,
        type: 'story_reply',
        entityId: story.id,
        message: `${actor?.name || 'Someone'} replied to your story: "${content.slice(0, 40)}"`
      });
    } catch {}
  }

  res.status(201).json({ ok: true });
});

module.exports = router;
