const express = require('express');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { upload } = require('../middleware/upload');
const { getPublicUser, hydratePost, createNotification, canViewPrivateAccount, canViewByAudience } = require('../utils/helpers');
const { uploadMediaFile } = require('../utils/cloudMedia');
const { syncUserToPg } = require('../utils/pgSync');
const { rankUsersForExplore, rankPostsForUser, ingestTelemetryBatch } = require('../utils/mlEngine');

const router = express.Router();

router.get('/search', authMiddleware, (req, res) => {
  const q = (req.query.q || '').trim();
  if (!q) {
    return res.json({ users: [], posts: [] });
  }
  const cleanTokens = q
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter((t) => t.length >= 2);
  const firstToken = cleanTokens[0]?.slice(0, 14) || '';
  const like = `%${q}%`;

  let users = [];
  if (firstToken) {
    users = db.prepare(`
      SELECT u.id, u.name, u.username, u.avatar, u.bio, u.location
      FROM user_search_chunks c
      JOIN users u ON u.id = c.user_id
      WHERE c.chunk = ?
      LIMIT 20
    `).all(firstToken);
  }
  if (users.length < 20) {
    const existingIds = new Set(users.map((u) => u.id));
    const fallbackUsers = db.prepare(`
      SELECT id, name, username, avatar, bio, location
      FROM users
      WHERE name LIKE ? OR username LIKE ? OR bio LIKE ?
      LIMIT 20
    `).all(like, like, like);
    for (const u of fallbackUsers) {
      if (!existingIds.has(u.id) && users.length < 20) users.push(u);
    }
  }

  let rawPosts = [];
  if (firstToken) {
    rawPosts = db.prepare(`
      SELECT p.* FROM post_search_chunks c
      JOIN posts p ON p.id = c.post_id
      WHERE c.chunk = ?
      ORDER BY p.created_at DESC
      LIMIT 20
    `).all(firstToken);
  }
  if (rawPosts.length < 20) {
    const existingPostIds = new Set(rawPosts.map((p) => p.id));
    const fallbackPosts = db.prepare(`
      SELECT p.* FROM posts p
      JOIN users u ON u.id = p.user_id
      WHERE COALESCE(p.is_archived, 0) = 0 AND (p.content LIKE ? OR u.name LIKE ? OR u.username LIKE ?)
      ORDER BY p.created_at DESC
      LIMIT 20
    `).all(like, like, like);
    for (const p of fallbackPosts) {
      if (!existingPostIds.has(p.id) && rawPosts.length < 20) rawPosts.push(p);
    }
  }

  const posts = rankPostsForUser(
    req.userId,
    rawPosts
      .filter((p) => !p.is_archived && canViewByAudience(req.userId, p.user_id, p.audience, p.audience_users))
      .map((p) => hydratePost(p, req.userId))
  ).posts;
  ingestTelemetryBatch(
    req.userId,
    [{ event_type: 'search', entity_type: 'search', entity_id: q, metadata: { query: q } }],
    req.app.get('io')
  );
  const followSet = new Set(
    db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(req.userId).map((r) => r.following_id)
  );
  const pendingSet = new Set(
    db.prepare('SELECT target_id FROM follow_requests WHERE requester_id = ?').all(req.userId).map((r) => r.target_id)
  );
  const privateSet = new Set(
    db.prepare('SELECT user_id FROM user_settings WHERE is_private = 1').all().map((r) => r.user_id)
  );
  const enrichedUsers = rankUsersForExplore(req.userId, users).map((u) => ({
    ...u,
    isFollowing: followSet.has(u.id),
    hasPendingRequest: pendingSet.has(u.id),
    isPrivate: privateSet.has(u.id)
  }));
  res.json({ users: enrichedUsers, posts });
});

router.get('/handle/:username', authMiddleware, (req, res) => {
  const clean = String(req.params.username || '').replace(/^@/, '').trim().toLowerCase();
  const user = db.prepare('SELECT id, name, username, avatar FROM users WHERE LOWER(username) = ?').get(clean);
  if (!user) return res.status(404).json({ error: 'User not found' });
  res.json({ user });
});

router.get('/suggestions', authMiddleware, (req, res) => {
  const users = db.prepare(`
    SELECT id, name, username, avatar, bio, location
    FROM users
    WHERE id != ?
    ORDER BY created_at DESC
    LIMIT 15
  `).all(req.userId);

  const followingSet = new Set(
    db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(req.userId).map((r) => r.following_id)
  );
  const pendingSet = new Set(
    db.prepare('SELECT target_id FROM follow_requests WHERE requester_id = ?').all(req.userId).map((r) => r.target_id)
  );
  const privateSet = new Set(
    db.prepare('SELECT user_id FROM user_settings WHERE is_private = 1').all().map((r) => r.user_id)
  );

  const result = rankUsersForExplore(
    req.userId,
    users.map((u) => ({
      ...u,
      isFollowing: followingSet.has(u.id),
      hasPendingRequest: pendingSet.has(u.id),
      isPrivate: privateSet.has(u.id)
    }))
  );

  res.json({ users: result });
});

router.get('/follow-requests', authMiddleware, (req, res) => {
  const requests = db.prepare(`
    SELECT fr.requester_id as id, u.name, u.username, u.avatar, fr.created_at
    FROM follow_requests fr
    JOIN users u ON u.id = fr.requester_id
    WHERE fr.target_id = ?
    ORDER BY fr.created_at DESC
  `).all(req.userId);
  res.json({ requests });
});

router.post('/follow-requests/:requesterId/respond', authMiddleware, (req, res) => {
  const requesterId = req.params.requesterId;
  const action = req.body?.action === 'accept' ? 'accept' : 'reject';
  const existingReq = db.prepare('SELECT 1 FROM follow_requests WHERE requester_id = ? AND target_id = ?').get(requesterId, req.userId);
  if (!existingReq) return res.status(404).json({ error: 'Follow request not found' });

  db.prepare('DELETE FROM follow_requests WHERE requester_id = ? AND target_id = ?').run(requesterId, req.userId);
  if (action === 'accept') {
    db.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)').run(requesterId, req.userId, Date.now());
    const actor = db.prepare('SELECT name FROM users WHERE id = ?').get(req.userId);
    createNotification(req.app.get('io'), req.app.get('onlineUsers'), {
      userId: requesterId,
      actorId: req.userId,
      type: 'follow',
      entityId: req.userId,
      message: `${actor?.name || 'Someone'} accepted your follow request`
    });
  }
  res.json({ ok: true, action });
});

router.get('/:id', authMiddleware, (req, res) => {
  const user = db.prepare('SELECT * FROM users WHERE id = ? OR username = ?').get(req.params.id, req.params.id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const followersCount = db.prepare('SELECT COUNT(*) as c FROM follows WHERE following_id = ?').get(user.id).c;
  const followingCount = db.prepare('SELECT COUNT(*) as c FROM follows WHERE follower_id = ?').get(user.id).c;
  const isFollowing = !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(req.userId, user.id);
  const isPrivate = !!db.prepare('SELECT is_private FROM user_settings WHERE user_id = ?').get(user.id)?.is_private;
  const hasPendingRequest = !!db.prepare('SELECT 1 FROM follow_requests WHERE requester_id = ? AND target_id = ?').get(req.userId, user.id);
  const canViewContent = user.id === req.userId || !isPrivate || isFollowing;

  const rawPosts = canViewContent
    ? db.prepare('SELECT * FROM posts WHERE user_id = ? AND COALESCE(is_archived, 0) = 0 ORDER BY is_pinned DESC, pin_order ASC, created_at DESC').all(user.id)
    : [];
  const posts = rawPosts
    .filter((p) => canViewByAudience(req.userId, p.user_id, p.audience, p.audience_users))
    .map((p) => hydratePost(p, req.userId));

  res.json({
    user: {
      ...getPublicUser(user),
      followersCount,
      followingCount,
      isFollowing,
      isPrivate,
      hasPendingRequest,
      canViewContent
    },
    posts
  });
});

router.put(
  '/profile',
  authMiddleware,
  upload.fields([
    { name: 'avatar', maxCount: 1 },
    { name: 'cover', maxCount: 1 }
  ]),
  (req, res) => {
    (async () => {
      try {
        const user = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
        if (!user) return res.status(404).json({ error: 'User not found' });

        const name = req.body.name?.trim() || user.name;
        let nextUsername = user.username;
        if (req.body.username !== undefined && req.body.username.trim() !== '') {
          const cleanUsername = req.body.username.trim().toLowerCase().replace(/[^a-z0-9_]/g, '');
          if (cleanUsername.length < 3) {
            return res.status(400).json({ error: 'Username must be at least 3 alphanumeric characters' });
          }
          const taken = db
            .prepare('SELECT id FROM users WHERE LOWER(username) = LOWER(?) AND id != ?')
            .get(cleanUsername, req.userId);
          if (taken) {
            return res.status(409).json({ error: 'Username already taken' });
          }
          nextUsername = cleanUsername;
        }
        const bio = req.body.bio !== undefined ? req.body.bio.trim() : user.bio;
        const location = req.body.location !== undefined ? req.body.location.trim() : user.location;
        const website = req.body.website !== undefined ? req.body.website.trim() : (user.website || '');
        const gender = req.body.gender !== undefined ? req.body.gender.trim() : (user.gender || 'Prefer not to say');
        let avatar = user.avatar;
        if (req.body.removeAvatar === 'true' || req.body.removeAvatar === true) {
          avatar = `https://api.dicebear.com/9.x/initials/svg?seed=${encodeURIComponent(name)}`;
        } else if (req.files?.avatar?.[0]) {
          avatar = (await uploadMediaFile(req.files.avatar[0])).url;
        } else if (req.body.avatarUrl && /^https?:\/\//i.test(req.body.avatarUrl.trim())) {
          avatar = req.body.avatarUrl.trim();
        }

        let cover = user.cover;
        if (req.body.removeCover === 'true' || req.body.removeCover === true) {
          cover = '';
        } else if (req.files?.cover?.[0]) {
          cover = (await uploadMediaFile(req.files.cover[0])).url;
        } else if (req.body.coverUrl && /^https?:\/\//i.test(req.body.coverUrl.trim())) {
          cover = req.body.coverUrl.trim();
        }

        db.prepare(`
          UPDATE users SET name = ?, username = ?, bio = ?, location = ?, website = ?, gender = ?, avatar = ?, cover = ? WHERE id = ?
        `).run(name, nextUsername, bio, location, website, gender, avatar, cover, req.userId);

        const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.userId);
        db.indexUserSearchChunks?.(updated);
        syncUserToPg(updated);
        res.json({ user: getPublicUser(updated) });
      } catch (err) {
        console.error('Profile update error:', err);
        res.status(500).json({ error: 'Failed to update profile' });
      }
    })();
  }
);

router.post('/:id/follow', authMiddleware, (req, res) => {
  const targetId = req.params.id;
  if (targetId === req.userId) {
    return res.status(400).json({ error: 'Cannot follow yourself' });
  }
  const target = db.prepare('SELECT id, name FROM users WHERE id = ?').get(targetId);
  if (!target) return res.status(404).json({ error: 'User not found' });

  const existing = db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(req.userId, targetId);
  let isFollowing = false;
  let requested = false;

  if (existing) {
    db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(req.userId, targetId);
    isFollowing = false;
  } else {
    const isTargetPrivate = !!db.prepare('SELECT is_private FROM user_settings WHERE user_id = ?').get(targetId)?.is_private;
    if (isTargetPrivate) {
      const existingReq = db.prepare('SELECT 1 FROM follow_requests WHERE requester_id = ? AND target_id = ?').get(req.userId, targetId);
      if (existingReq) {
        db.prepare('DELETE FROM follow_requests WHERE requester_id = ? AND target_id = ?').run(req.userId, targetId);
        requested = false;
      } else {
        db.prepare('INSERT INTO follow_requests (requester_id, target_id, created_at) VALUES (?, ?, ?)').run(req.userId, targetId, Date.now());
        requested = true;
        const actor = db.prepare('SELECT name FROM users WHERE id = ?').get(req.userId);
        createNotification(req.app.get('io'), req.app.get('onlineUsers'), {
          userId: targetId,
          actorId: req.userId,
          type: 'follow_request',
          entityId: req.userId,
          message: `${actor.name} requested to follow you`
        });
      }
    } else {
      db.prepare('INSERT INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)').run(req.userId, targetId, Date.now());
      isFollowing = true;
      const actor = db.prepare('SELECT name FROM users WHERE id = ?').get(req.userId);
      createNotification(req.app.get('io'), req.app.get('onlineUsers'), {
        userId: targetId,
        actorId: req.userId,
        type: 'follow',
        entityId: req.userId,
        message: `${actor.name} started following you`
      });
    }
  }

  const followersCount = db.prepare('SELECT COUNT(*) as c FROM follows WHERE following_id = ?').get(targetId).c;
  const followingCount = db.prepare('SELECT COUNT(*) as c FROM follows WHERE follower_id = ?').get(req.userId).c;
  res.json({ isFollowing, requested, followersCount, followingCount });
});

router.get('/:id/followers', authMiddleware, (req, res) => {
  if (!canViewPrivateAccount(req.userId, req.params.id)) {
    return res.json({ users: [], isPrivateLocked: true });
  }
  const rows = db.prepare(`
    SELECT u.id, u.name, u.username, u.avatar, u.bio
    FROM follows f
    JOIN users u ON u.id = f.follower_id
    WHERE f.following_id = ?
    ORDER BY f.created_at DESC
  `).all(req.params.id);

  const myFollowing = new Set(
    db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(req.userId).map((r) => r.following_id)
  );
  res.json({
    users: rows.map((u) => ({ ...u, isFollowing: myFollowing.has(u.id), followsMe: true }))
  });
});

router.delete('/followers/:followerId', authMiddleware, (req, res) => {
  const followerId = req.params.followerId;
  db.prepare('DELETE FROM follows WHERE follower_id = ? AND following_id = ?').run(followerId, req.userId);
  const followersCount = db.prepare('SELECT COUNT(*) as c FROM follows WHERE following_id = ?').get(req.userId).c;
  res.json({ ok: true, followersCount });
});

router.get('/:id/following', authMiddleware, (req, res) => {
  if (!canViewPrivateAccount(req.userId, req.params.id)) {
    return res.json({ users: [], isPrivateLocked: true });
  }
  const rows = db.prepare(`
    SELECT u.id, u.name, u.username, u.avatar, u.bio
    FROM follows f
    JOIN users u ON u.id = f.following_id
    WHERE f.follower_id = ?
    ORDER BY f.created_at DESC
  `).all(req.params.id);

  const myFollowing = new Set(
    db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(req.userId).map((r) => r.following_id)
  );
  res.json({
    users: rows.map((u) => ({ ...u, isFollowing: myFollowing.has(u.id) }))
  });
});

module.exports = router;
