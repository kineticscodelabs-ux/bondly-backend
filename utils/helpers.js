const db = require('../db');
const { v4: uuidv4 } = require('uuid');

function getPublicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    email: user.email,
    phone: user.phone || '',
    telegram_chat_id: user.telegram_chat_id || '',
    two_fa_enabled: !!user.two_fa_enabled,
    two_fa_channel: user.two_fa_channel || 'whatsapp',
    website: user.website || '',
    gender: user.gender || 'Prefer not to say',
    verified_human: !!user.verified_human,
    radar_opt_in: !!user.radar_opt_in,
    city: user.city || '',
    avatar: user.avatar,
    cover: user.cover,
    bio: user.bio,
    location: user.location,
    created_at: user.created_at
  };
}

function createNotification(io, onlineUsers, { userId, actorId, type, entityId = '', message }) {
  if (!userId || userId === actorId) return null;

  try {
    const prefs = db.prepare('SELECT notif_likes, notif_comments, notif_follows, notif_messages, quiet_mode FROM user_settings WHERE user_id = ?').get(userId);
    if (prefs) {
      if (prefs.quiet_mode === 1) return null;
      if ((type === 'reaction' || type === 'story_reaction') && prefs.notif_likes === 0) return null;
      if ((type === 'comment' || type === 'reply' || type === 'story_reply') && prefs.notif_comments === 0) return null;
      if (type === 'follow' && prefs.notif_follows === 0) return null;
      if (type === 'message' && prefs.notif_messages === 0) return null;
    }
  } catch {}

  const id = uuidv4();
  const createdAt = Date.now();
  db.prepare(`
    INSERT INTO notifications (id, user_id, actor_id, type, entity_id, message, is_read, created_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?)
  `).run(id, userId, actorId, type, entityId, message, createdAt);
  try {
    require('./pgSync').schedulePgSync?.();
  } catch {}

  const actor = db.prepare('SELECT id, name, username, avatar FROM users WHERE id = ?').get(actorId);
  const notif = {
    id,
    user_id: userId,
    actor_id: actorId,
    type,
    entity_id: entityId,
    message,
    is_read: 0,
    created_at: createdAt,
    actor
  };

  if (io && onlineUsers) {
    const sockets = onlineUsers.get(userId);
    if (sockets && sockets.size > 0) {
      for (const sid of sockets) {
        io.to(sid).emit('notification:new', notif);
      }
    } else {
      try {
        const { sendCallPushToUser } = require('./webPush');
        sendCallPushToUser(userId, {
          title: actor?.name ? `${actor.name} · Bondly` : 'Bondly',
          body: message,
          url: '/'
        }).catch(() => {});
      } catch {}
    }
  }
  return notif;
}

function hydratePost(post, currentUserId) {
  if (!post) return null;
  const author = db.prepare('SELECT id, name, username, avatar, verified_human FROM users WHERE id = ?').get(post.user_id);
  const collabAuthor = post.collab_user_id
    ? db.prepare('SELECT id, name, username, avatar, verified_human FROM users WHERE id = ?').get(post.collab_user_id)
    : null;

  // Reactions summary
  const reactions = db.prepare(`
    SELECT pr.type, pr.user_id, u.name, u.avatar
    FROM post_reactions pr
    JOIN users u ON u.id = pr.user_id
    WHERE pr.post_id = ?
  `).all(post.id);

  const reactionCounts = {};
  let userReaction = null;
  for (const r of reactions) {
    reactionCounts[r.type] = (reactionCounts[r.type] || 0) + 1;
    if (r.user_id === currentUserId) {
      userReaction = r.type;
    }
  }

  // Comments with nested replies
  const rawComments = db.prepare(`
    SELECT c.*, u.name as author_name, u.username as author_username, u.avatar as author_avatar
    FROM comments c
    JOIN users u ON u.id = c.user_id
    WHERE c.post_id = ?
    ORDER BY c.created_at ASC
  `).all(post.id);

  const commentReactionRows = db.prepare(`
    SELECT cr.comment_id, cr.user_id, cr.type
    FROM comment_reactions cr
    JOIN comments c ON c.id = cr.comment_id
    WHERE c.post_id = ?
  `).all(post.id);

  const commentReactionsMap = {};
  for (const cr of commentReactionRows) {
    if (!commentReactionsMap[cr.comment_id]) {
      commentReactionsMap[cr.comment_id] = { count: 0, userReaction: null };
    }
    commentReactionsMap[cr.comment_id].count += 1;
    if (cr.user_id === currentUserId) {
      commentReactionsMap[cr.comment_id].userReaction = cr.type;
    }
  }

  const commentMap = {};
  const topComments = [];
  for (const c of rawComments) {
    const formatted = {
      id: c.id,
      post_id: c.post_id,
      user_id: c.user_id,
      parent_id: c.parent_id,
      content: c.content,
      created_at: c.created_at,
      author: {
        id: c.user_id,
        name: c.author_name,
        username: c.author_username,
        avatar: c.author_avatar
      },
      reactionsCount: commentReactionsMap[c.id]?.count || 0,
      userReaction: commentReactionsMap[c.id]?.userReaction || null,
      replies: []
    };
    commentMap[c.id] = formatted;
  }

  for (const c of rawComments) {
    const node = commentMap[c.id];
    if (c.parent_id && commentMap[c.parent_id]) {
      commentMap[c.parent_id].replies.push(node);
    } else {
      topComments.push(node);
    }
  }

  let sharedPost = null;
  if (post.shared_post_id) {
    const orig = db.prepare('SELECT * FROM posts WHERE id = ?').get(post.shared_post_id);
    if (orig) {
      const origAuthor = db.prepare('SELECT id, name, username, avatar FROM users WHERE id = ?').get(orig.user_id);
      sharedPost = {
        id: orig.id,
        content: orig.content,
        media_url: orig.media_url,
        media_type: orig.media_type,
        created_at: orig.created_at,
        author: origAuthor
      };
    }
  }

  let isSaved = false;
  if (currentUserId) {
    try {
      isSaved = !!db.prepare('SELECT 1 FROM saved_posts WHERE user_id = ? AND post_id = ?').get(currentUserId, post.id);
    } catch {}
  }

  return {
    ...post,
    isSaved,
    media_urls: post.media_urls ? JSON.parse(post.media_urls) : [],
    poll_options: post.poll_options ? JSON.parse(post.poll_options) : [],
    poll_votes: post.poll_votes ? JSON.parse(post.poll_votes) : {},
    music: post.music_json ? (() => { try { return JSON.parse(post.music_json); } catch { return null; } })() : null,
    author,
    collabAuthor,
    reactions,
    reactionCounts,
    totalReactions: reactions.length,
    userReaction,
    comments: topComments,
    totalComments: rawComments.length,
    sharedPost
  };
}

function archiveDeletedRecord(userId, entityType, record, originalCreatedAt = 0) {
  if (!userId || !entityType || !record) return;
  try {
    const id = uuidv4();
    const originalId = String(record.id || id);
    const createdAt = Number(originalCreatedAt || record.created_at || 0);
    db.prepare(`
      INSERT INTO deleted_data_archive (id, user_id, entity_type, original_id, payload, original_created_at, deleted_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(id, userId, entityType, originalId, JSON.stringify(record), createdAt, Date.now());
    try {
      require('./pgSync').schedulePgSync?.();
    } catch {}
  } catch (err) {
    console.error('archiveDeletedRecord error:', err?.message || err);
  }
}

function canViewPrivateAccount(viewerId, ownerId) {
  if (!ownerId || !viewerId || viewerId === ownerId) return true;
  try {
    const st = db.prepare('SELECT is_private FROM user_settings WHERE user_id = ?').get(ownerId);
    if (!st || !st.is_private) return true;
    return !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(viewerId, ownerId);
  } catch {
    return true;
  }
}

function canViewByAudience(viewerId, ownerId, audience = 'public', audienceUsersJson = '[]', ctx = {}) {
  if (!viewerId || viewerId === ownerId) return true;
  if (!canViewPrivateAccount(viewerId, ownerId)) return false;
  if (ctx.hideStorySet?.has(viewerId)) return false;

  const mode = audience || 'public';
  if (mode === 'public') return true;

  let list = [];
  try {
    const parsed = typeof audienceUsersJson === 'string' ? JSON.parse(audienceUsersJson) : audienceUsersJson;
    if (Array.isArray(parsed)) list = parsed;
  } catch {}

  if (mode === 'followers') {
    return !!db.prepare('SELECT 1 FROM follows WHERE follower_id = ? AND following_id = ?').get(viewerId, ownerId);
  }
  if (mode === 'close_friends') {
    return !!db.prepare(`SELECT 1 FROM user_relations WHERE user_id = ? AND target_id = ? AND type = 'close_friend'`).get(ownerId, viewerId);
  }
  if (mode === 'exclude') {
    return !list.includes(viewerId);
  }
  if (mode === 'only') {
    return list.includes(viewerId);
  }
  return true;
}

module.exports = {
  getPublicUser,
  createNotification,
  hydratePost,
  archiveDeletedRecord,
  canViewPrivateAccount,
  canViewByAudience
};
