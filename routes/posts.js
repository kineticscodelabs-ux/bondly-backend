const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { upload } = require('../middleware/upload');
const { hydratePost, createNotification, archiveDeletedRecord, canViewByAudience } = require('../utils/helpers');
const { uploadMediaFile } = require('../utils/cloudMedia');
const { syncPostToPg, deletePostFromPg } = require('../utils/pgSync');
const { analyzeTextSafety } = require('./ai');
const { rankPostsForUser, ingestTelemetryBatch, getOrCreatePostMeta, enrichPostMultimodalAsync } = require('../utils/mlEngine');

const router = express.Router();

function notifyMentions(io, onlineUsers, text, actorId, actorName, postId, verb = 'mentioned you in a post') {
  if (!text) return;
  const matches = String(text).match(/@([a-z0-9_]{3,30})/gi);
  if (!matches) return;
  const seen = new Set();
  for (const raw of matches) {
    const uname = raw.slice(1).toLowerCase();
    if (seen.has(uname)) continue;
    seen.add(uname);
    try {
      const target = db.prepare('SELECT id FROM users WHERE LOWER(username) = ?').get(uname);
      if (target && target.id !== actorId) {
        createNotification(io, onlineUsers, {
          userId: target.id,
          actorId,
          type: 'mention',
          entityId: postId,
          message: `${actorName || 'Someone'} ${verb}: "${String(text).slice(0, 40)}"`
        });
      }
    } catch {}
  }
}

router.get('/feed', authMiddleware, (req, res) => {
  const category = req.query.category || 'all';
  const sort = req.query.sort || 'latest';
  const validCategories = ['post', 'fragment', 'vibe'];
  const now = Date.now();

  const whereParts = ['(p.scheduled_at IS NULL OR p.scheduled_at <= ?)', 'COALESCE(p.is_archived, 0) = 0'];
  const params = [now];
  if (validCategories.includes(category)) {
    whereParts.push('p.category = ?');
    params.push(category);
  }
  const whereClause = `WHERE ${whereParts.join(' AND ')}`;

  const orderClause =
    sort === 'popular' || sort === 'smart'
      ? `ORDER BY (
          (SELECT COUNT(*) FROM post_reactions pr WHERE pr.post_id = p.id) * 2 +
          (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) * 3 +
          p.shares_count * 4
        ) DESC, p.created_at DESC`
      : 'ORDER BY p.created_at DESC';

  const sql = `SELECT p.* FROM posts p ${whereClause} ${orderClause} LIMIT 60`;
  const rawPosts = db.prepare(sql).all(...params);

  const blockedSet = new Set(
    db.prepare(`SELECT target_id FROM user_relations WHERE user_id = ? AND type = 'blocked'`).all(req.userId).map((r) => r.target_id)
  );
  const followSet = new Set(
    db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(req.userId).map((r) => r.following_id)
  );
  let posts = rawPosts
    .filter((p) => !blockedSet.has(p.user_id))
    .filter((p) => !p.is_trial || p.user_id === req.userId || !followSet.has(p.user_id))
    .filter((p) => canViewByAudience(req.userId, p.user_id, p.audience, p.audience_users))
    .map((p) => hydratePost(p, req.userId));

  if (sort === 'custom') {
    const cfSet = new Set(
      db.prepare(`SELECT target_id FROM user_relations WHERE user_id = ? AND type = 'close_friend'`).all(req.userId).map((r) => r.target_id)
    );
    const followSet = new Set(
      db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(req.userId).map((r) => r.following_id)
    );
    const sRow = db.prepare('SELECT feed_weights FROM user_settings WHERE user_id = ?').get(req.userId);
    let weights = { closeFriends: 50, following: 30, explore: 20 };
    try {
      if (sRow?.feed_weights) weights = JSON.parse(sRow.feed_weights);
    } catch {}

    posts.sort((a, b) => {
      const scoreOf = (p) => {
        const base = cfSet.has(p.user_id)
          ? (weights.closeFriends || 50)
          : followSet.has(p.user_id)
          ? (weights.following || 30)
          : (weights.explore || 20);
        return base + (p.totalReactions || 0) * 2 + (p.totalComments || 0);
      };
      return scoreOf(b) - scoreOf(a);
    });
  }

  if (sort === 'for_you' || sort === 'smart') {
    const ranked = rankPostsForUser(req.userId, posts, {
      mood: req.query.mood,
      networkType: req.query.net
    });
    return res.json({
      posts: ranked.posts,
      ml: {
        effectiveMood: ranked.effectiveMood,
        dopamineMode: ranked.dopamineMode,
        doomScrollActive: ranked.doomScrollActive,
        pipelineStats: ranked.pipelineStats
      }
    });
  }

  const enriched = rankPostsForUser(req.userId, posts, { mood: req.query.mood });
  const metaMap = new Map(enriched.posts.map((p) => [p.id, p.mlMeta]));
  posts = posts.map((p) => ({ ...p, mlMeta: metaMap.get(p.id) }));

  res.json({
    posts,
    ml: {
      effectiveMood: enriched.effectiveMood,
      dopamineMode: enriched.dopamineMode,
      doomScrollActive: enriched.doomScrollActive
    }
  });
});

router.get('/explore', authMiddleware, (req, res) => {
  const rawPosts = db.prepare(`
    SELECT p.*, (
      (SELECT COUNT(*) FROM post_reactions pr WHERE pr.post_id = p.id) +
      (SELECT COUNT(*) FROM comments c WHERE c.post_id = p.id) +
      p.shares_count
    ) as score
    FROM posts p
    WHERE COALESCE(p.is_archived, 0) = 0
    ORDER BY score DESC, p.created_at DESC
    LIMIT 60
  `).all();
  const blockedSet = new Set(
    db.prepare(`SELECT target_id FROM user_relations WHERE user_id = ? AND type = 'blocked'`).all(req.userId).map((r) => r.target_id)
  );
  const posts = rawPosts
    .filter((p) => !blockedSet.has(p.user_id))
    .filter((p) => canViewByAudience(req.userId, p.user_id, p.audience, p.audience_users))
    .map((p) => hydratePost(p, req.userId));
  const ranked = rankPostsForUser(req.userId, posts, { mood: req.query.mood });
  res.json({ posts: ranked.posts, ml: { effectiveMood: ranked.effectiveMood } });
});

router.post(
  '/',
  authMiddleware,
  upload.fields([
    { name: 'media', maxCount: 1 },
    { name: 'mediaFiles', maxCount: 6 }
  ]),
  async (req, res) => {
    try {
      const content = (req.body.content || '').trim();
      let mediaUrl = '';
      let mediaType = '';
      const mediaUrls = [];

      const singleFile = req.file || req.files?.media?.[0];
      const multiFiles = req.files?.mediaFiles || [];

      if (multiFiles.length > 0) {
        for (const f of multiFiles) {
          const uploaded = await uploadMediaFile(f);
          mediaUrls.push(uploaded.url);
        }
        mediaUrl = mediaUrls[0] || '';
        mediaType = 'image';
      } else if (singleFile) {
        const uploaded = await uploadMediaFile(singleFile);
        mediaUrl = uploaded.url;
        mediaType = uploaded.mediaType;
      }

      const pollQuestion = (req.body.pollQuestion || '').trim();
      let pollOptions = [];
      try {
        if (req.body.pollOptions) {
          pollOptions = Array.isArray(req.body.pollOptions)
            ? req.body.pollOptions
            : JSON.parse(req.body.pollOptions);
        }
      } catch {
        pollOptions = String(req.body.pollOptions || '').split(',').map((s) => s.trim()).filter(Boolean);
      }

      if (!content && !mediaUrl && !pollQuestion) {
        return res.status(400).json({ error: 'Post cannot be empty' });
      }
      const mod = analyzeTextSafety(content);
      if (!mod.safe) {
        return res.status(400).json({ error: mod.reasons[0] || 'Content blocked by AI moderation' });
      }

      let category = 'post';
      if (mediaType === 'video') {
        category = 'vibe';
      } else if (mediaType === 'image' || pollQuestion) {
        category = 'post';
      } else {
        category = req.body.category === 'post' ? 'post' : 'fragment';
      }

      const scheduledAt = req.body.scheduledAt ? Number(req.body.scheduledAt) : null;
      const amaQuestion = (req.body.amaQuestion || '').trim();
      const isTrial = req.body.isTrial === 'true' || req.body.isTrial === true ? 1 : 0;
      const feeling = (req.body.feeling || '').trim();
      const locationTag = (req.body.locationTag || '').trim();
      const musicJson = req.body.music
        ? (typeof req.body.music === 'string' ? req.body.music : JSON.stringify(req.body.music))
        : '';

      let collabUserId = null;
      if (req.body.collabUsername) {
        const cleanCollab = req.body.collabUsername.trim().replace(/^@/, '').toLowerCase();
        const collabUser = db.prepare('SELECT id FROM users WHERE username = ?').get(cleanCollab);
        if (collabUser && collabUser.id !== req.userId) collabUserId = collabUser.id;
      }

      const validAudiences = ['public', 'followers', 'close_friends', 'exclude', 'only'];
      const audience = validAudiences.includes(req.body.audience) ? req.body.audience : 'public';
      let audienceUsers = '[]';
      try {
        const parsedAud = typeof req.body.audienceUsers === 'string' ? JSON.parse(req.body.audienceUsers) : req.body.audienceUsers;
        if (Array.isArray(parsedAud)) audienceUsers = JSON.stringify(parsedAud.filter(Boolean));
      } catch {}

      const id = uuidv4();
      const now = Date.now();
      db.prepare(`
        INSERT INTO posts (id, user_id, content, media_url, media_type, media_urls, category, is_trial, feeling, location_tag, poll_question, poll_options, poll_votes, scheduled_at, collab_user_id, ama_question, music_json, audience, audience_users, shared_post_id, shares_count, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', ?, ?, ?, ?, ?, ?, NULL, 0, ?, ?)
      `).run(
        id, req.userId, content, mediaUrl, mediaType,
        mediaUrls.length ? JSON.stringify(mediaUrls) : '',
        category, isTrial, feeling, locationTag,
        pollQuestion, pollOptions.length ? JSON.stringify(pollOptions) : '',
        scheduledAt, collabUserId, amaQuestion, musicJson, audience, audienceUsers, now, now
      );

      const rawPost = db.prepare('SELECT * FROM posts WHERE id = ?').get(id);
      db.indexPostSearchChunks?.(rawPost);
      getOrCreatePostMeta(rawPost);
      enrichPostMultimodalAsync(rawPost);
      syncPostToPg(rawPost);
      const post = hydratePost(rawPost, req.userId);
      try {
        const actor = db.prepare('SELECT name FROM users WHERE id = ?').get(req.userId);
        notifyMentions(req.app.get('io'), req.app.get('onlineUsers'), content, req.userId, actor?.name, id, 'mentioned you in a post');
      } catch {}
      if ((!scheduledAt || scheduledAt <= now) && !isTrial) {
        req.app.get('io')?.emit('post:new', post);
      }
      res.status(201).json({ post, scheduled: !!(scheduledAt && scheduledAt > now) });
    } catch (err) {
      console.error('Create post error:', err);
      res.status(500).json({ error: 'Failed to create post' });
    }
  }
);

router.put('/:id', authMiddleware, (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found' });
  if (post.user_id !== req.userId) return res.status(403).json({ error: 'Not authorized' });

  const content = (req.body.content || '').trim();
  if (!content && !post.media_url && !post.shared_post_id) {
    return res.status(400).json({ error: 'Post cannot be empty' });
  }

  db.prepare('UPDATE posts SET content = ?, updated_at = ? WHERE id = ?').run(content, Date.now(), post.id);
  const rawUpdated = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id);
  syncPostToPg(rawUpdated);
  const updated = hydratePost(rawUpdated, req.userId);
  res.json({ post: updated });
});

router.delete('/:id', authMiddleware, (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found' });
  if (post.user_id !== req.userId) return res.status(403).json({ error: 'Not authorized' });

  archiveDeletedRecord(post.user_id, 'post', post, post.created_at);
  db.prepare('DELETE FROM posts WHERE id = ?').run(post.id);
  deletePostFromPg(post.id);
  res.json({ deletedId: post.id });
});

router.post('/:id/react', authMiddleware, (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post not found' });

    const type = req.body.type || 'like';
    const validTypes = ['like', 'love', 'haha', 'wow', 'sad', 'angry'];
    if (!validTypes.includes(type)) {
      return res.status(400).json({ error: 'Invalid reaction type' });
    }

    const existing = db.prepare('SELECT type FROM post_reactions WHERE post_id = ? AND user_id = ?').get(post.id, req.userId);

    if (existing && existing.type === type) {
      db.prepare('DELETE FROM post_reactions WHERE post_id = ? AND user_id = ?').run(post.id, req.userId);
    } else if (existing) {
      db.prepare('UPDATE post_reactions SET type = ?, created_at = ? WHERE post_id = ? AND user_id = ?').run(type, Date.now(), post.id, req.userId);
    } else {
      db.prepare('INSERT INTO post_reactions (post_id, user_id, type, created_at) VALUES (?, ?, ?, ?)').run(post.id, req.userId, type, Date.now());
      try {
        const actor = db.prepare('SELECT name FROM users WHERE id = ?').get(req.userId);
        createNotification(req.app.get('io'), req.app.get('onlineUsers'), {
          userId: post.user_id,
          actorId: req.userId,
          type: 'reaction',
          entityId: post.id,
          message: `${actor?.name || 'Someone'} reacted (${type}) to your post`
        });
      } catch (notifErr) {
        console.error('Reaction notification error:', notifErr);
      }
    }

    try {
      ingestTelemetryBatch(
        req.userId,
        [{ event_type: 'reaction', entity_type: post.category || 'post', entity_id: post.id, metadata: { reactionType: type } }],
        req.app.get('io')
      );
    } catch (mlErr) {
      console.error('Reaction telemetry error:', mlErr);
    }

    const updated = hydratePost(post, req.userId);
    res.json({ post: updated });
  } catch (err) {
    console.error('Post react error:', err);
    res.status(500).json({ error: err?.message || 'Failed to update reaction' });
  }
});

router.post('/:id/comments', authMiddleware, (req, res) => {
  try {
    const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
    if (!post) return res.status(404).json({ error: 'Post not found' });

    const actor = db.prepare('SELECT id, name FROM users WHERE id = ?').get(req.userId);
    if (!actor) return res.status(401).json({ error: 'Session expired — please sign in again' });

    const content = (req.body.content || '').trim();
    const parentId = req.body.parentId || null;
    if (!content) return res.status(400).json({ error: 'Comment cannot be empty' });
    const mod = analyzeTextSafety(content);
    if (!mod.safe) {
      return res.status(400).json({ error: mod.reasons[0] || 'Comment blocked by AI moderation' });
    }

    const authorSettings = db.prepare('SELECT comment_audience, hidden_words FROM user_settings WHERE user_id = ?').get(post.user_id);
    if (authorSettings && post.user_id !== req.userId) {
      if (authorSettings.comment_audience === 'none') {
        return res.status(403).json({ error: 'Comments are turned off by the author' });
      }
      if (authorSettings.comment_audience === 'followers') {
        const isFollower = db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(req.userId, post.user_id);
        if (!isFollower) {
          return res.status(403).json({ error: 'Only followers can comment on this post' });
        }
      }
    }
    if (authorSettings?.hidden_words) {
      const words = authorSettings.hidden_words.split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
      const lower = content.toLowerCase();
      if (words.some((w) => lower.includes(w))) {
        return res.status(400).json({ error: 'Comment contains a word filtered by the author' });
      }
    }

    let validParentId = null;
    if (parentId) {
      const parentComment = db.prepare('SELECT id, user_id FROM comments WHERE id = ? AND post_id = ?').get(parentId, post.id);
      if (parentComment) validParentId = parentComment.id;
    }

    const id = uuidv4();
    db.prepare('INSERT INTO comments (id, post_id, user_id, parent_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
      id, post.id, req.userId, validParentId, content, Date.now()
    );

    try {
      if (validParentId) {
        const parentComment = db.prepare('SELECT user_id FROM comments WHERE id = ?').get(validParentId);
        if (parentComment) {
          createNotification(req.app.get('io'), req.app.get('onlineUsers'), {
            userId: parentComment.user_id,
            actorId: req.userId,
            type: 'reply',
            entityId: post.id,
            message: `${actor.name} replied to your comment: "${content.slice(0, 40)}"`
          });
        }
      } else {
        createNotification(req.app.get('io'), req.app.get('onlineUsers'), {
          userId: post.user_id,
          actorId: req.userId,
          type: 'comment',
          entityId: post.id,
          message: `${actor.name} commented on your post: "${content.slice(0, 40)}"`
        });
      }
      notifyMentions(req.app.get('io'), req.app.get('onlineUsers'), content, req.userId, actor.name, post.id, 'mentioned you in a comment');
    } catch (notifErr) {
      console.error('Comment notification error:', notifErr);
    }

    try {
      ingestTelemetryBatch(
        req.userId,
        [{ event_type: 'comment', entity_type: post.category || 'post', entity_id: post.id }],
        req.app.get('io')
      );
    } catch (mlErr) {
      console.error('Comment telemetry error:', mlErr);
    }

    const updated = hydratePost(post, req.userId);
    res.status(201).json({ post: updated });
  } catch (err) {
    console.error('Add comment error:', err);
    res.status(500).json({ error: err?.message || 'Failed to add comment' });
  }
});

router.delete('/:postId/comments/:commentId', authMiddleware, (req, res) => {
  const comment = db.prepare('SELECT * FROM comments WHERE id = ? AND post_id = ?').get(req.params.commentId, req.params.postId);
  if (!comment) return res.status(404).json({ error: 'Comment not found' });

  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.postId);
  if (comment.user_id !== req.userId && post?.user_id !== req.userId) {
    return res.status(403).json({ error: 'Not authorized' });
  }

  archiveDeletedRecord(comment.user_id, 'comment', comment, comment.created_at);
  db.prepare('DELETE FROM comments WHERE id = ? OR parent_id = ?').run(comment.id, comment.id);
  ingestTelemetryBatch(
    req.userId,
    [{ event_type: 'reaction', entity_type: post.category || 'post', entity_id: post.id, metadata: { reactionType: type } }],
    req.app.get('io')
  );
  const updated = hydratePost(post, req.userId);
  res.json({ post: updated });
});

router.post('/:postId/comments/:commentId/react', authMiddleware, (req, res) => {
  const comment = db.prepare('SELECT * FROM comments WHERE id = ? AND post_id = ?').get(req.params.commentId, req.params.postId);
  if (!comment) return res.status(404).json({ error: 'Comment not found' });

  const existing = db.prepare('SELECT 1 FROM comment_reactions WHERE comment_id = ? AND user_id = ?').get(comment.id, req.userId);
  if (existing) {
    db.prepare('DELETE FROM comment_reactions WHERE comment_id = ? AND user_id = ?').run(comment.id, req.userId);
  } else {
    db.prepare('INSERT INTO comment_reactions (comment_id, user_id, type, created_at) VALUES (?, ?, ?, ?)').run(comment.id, req.userId, 'like', Date.now());
  }

  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.postId);
  res.json({ post: hydratePost(post, req.userId) });
});

router.post('/:id/share', authMiddleware, (req, res) => {
  const orig = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!orig) return res.status(404).json({ error: 'Post not found' });

  const authorSettings = db.prepare('SELECT allow_sharing FROM user_settings WHERE user_id = ?').get(orig.user_id);
  if (authorSettings && !authorSettings.allow_sharing && orig.user_id !== req.userId) {
    return res.status(403).json({ error: 'Sharing is disabled by the author' });
  }

  const targetId = orig.shared_post_id || orig.id;
  db.prepare('UPDATE posts SET shares_count = shares_count + 1 WHERE id = ?').run(orig.id);

  const id = uuidv4();
  const now = Date.now();
  const caption = (req.body.caption || '').trim();
  db.prepare(`
    INSERT INTO posts (id, user_id, content, media_url, media_type, category, shared_post_id, shares_count, created_at, updated_at)
    VALUES (?, ?, ?, '', '', 'post', ?, 0, ?, ?)
  `).run(id, req.userId, caption, targetId, now, now);

  const actor = db.prepare('SELECT name FROM users WHERE id = ?').get(req.userId);
  createNotification(req.app.get('io'), req.app.get('onlineUsers'), {
    userId: orig.user_id,
    actorId: req.userId,
    type: 'share',
    entityId: id,
    message: `${actor.name} shared your post`
  });

  ingestTelemetryBatch(
    req.userId,
    [{ event_type: 'share', entity_type: orig.category || 'post', entity_id: orig.id }],
    req.app.get('io')
  );
  const rawShared = db.prepare('SELECT * FROM posts WHERE id = ?').get(id);
  syncPostToPg(rawShared);
  const sharedPost = hydratePost(rawShared, req.userId);
  res.status(201).json({ post: sharedPost });
});

router.post('/reorder', authMiddleware, (req, res) => {
  const orderedIds = Array.isArray(req.body.orderedIds) ? req.body.orderedIds : [];
  const stmt = db.prepare('UPDATE posts SET pin_order = ? WHERE id = ? AND user_id = ?');
  orderedIds.forEach((postId, idx) => {
    stmt.run(idx + 1, postId, req.userId);
  });
  res.json({ ok: true });
});

router.post('/:id/pin', authMiddleware, (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found' });
  if (post.user_id !== req.userId) return res.status(403).json({ error: 'Only author can pin this post' });

  const nextPinned = post.is_pinned ? 0 : 1;
  db.prepare('UPDATE posts SET is_pinned = ? WHERE id = ?').run(nextPinned, post.id);
  const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id);
  res.json({ post: hydratePost(updated, req.userId) });
});

router.get('/archived', authMiddleware, (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT * FROM posts
      WHERE user_id = ? AND COALESCE(is_archived, 0) = 1
      ORDER BY created_at DESC
    `).all(req.userId);
    res.json({ posts: rows.map((p) => hydratePost(p, req.userId)) });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to load archived posts' });
  }
});

router.post('/:id/archive', authMiddleware, (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found' });
  if (post.user_id !== req.userId) return res.status(403).json({ error: 'Only author can archive this post' });
  const nextArchived = post.is_archived ? 0 : 1;
  db.prepare('UPDATE posts SET is_archived = ?, updated_at = ? WHERE id = ?').run(nextArchived, Date.now(), post.id);
  const updated = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id);
  syncPostToPg(updated);
  res.json({ archived: !!nextArchived, post: hydratePost(updated, req.userId) });
});

router.get('/saved', authMiddleware, (req, res) => {
  try {
    const rows = db.prepare(`
      SELECT p.* FROM saved_posts sp
      JOIN posts p ON p.id = sp.post_id
      WHERE sp.user_id = ?
      ORDER BY sp.created_at DESC
    `).all(req.userId);
    res.json({ posts: rows.map((p) => hydratePost(p, req.userId)) });
  } catch (err) {
    res.status(500).json({ error: err.message || 'Failed to load saved posts' });
  }
});

router.post('/:id/save', authMiddleware, (req, res) => {
  const post = db.prepare('SELECT id FROM posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found' });
  const existing = db.prepare('SELECT 1 FROM saved_posts WHERE user_id = ? AND post_id = ?').get(req.userId, post.id);
  if (existing) {
    db.prepare('DELETE FROM saved_posts WHERE user_id = ? AND post_id = ?').run(req.userId, post.id);
    return res.json({ saved: false });
  }
  db.prepare('INSERT INTO saved_posts (user_id, post_id, created_at) VALUES (?, ?, ?)').run(req.userId, post.id, Date.now());
  res.json({ saved: true });
});

router.post('/:id/report', authMiddleware, (req, res) => {
  const post = db.prepare('SELECT id FROM posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found' });
  const reason = (req.body?.reason || 'Inappropriate content').trim().slice(0, 300);
  db.prepare(`
    INSERT INTO reports (id, reporter_id, target_type, target_id, reason, status, created_at)
    VALUES (?, ?, 'post', ?, ?, 'open', ?)
  `).run(uuidv4(), req.userId, post.id, reason, Date.now());
  res.json({ ok: true });
});

module.exports = router;
