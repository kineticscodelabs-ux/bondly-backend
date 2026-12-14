const { Pool } = require('pg');
const db = require('../db');

let pool = null;
let syncTimer = null;
let syncing = false;

function getSqlPool() {
  const url = process.env.FREE_SQL_URL || process.env.DATABASE_URL;
  if (!url) return null;
  if (!pool) {
    pool = new Pool({
      connectionString: url,
      ssl: url.includes('localhost') || url.includes('127.0.0.1') ? false : { rejectUnauthorized: false }
    });
  }
  return pool;
}

async function ensureTables(p) {
  await p.query(`
    CREATE TABLE IF NOT EXISTS bondly_users (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      username TEXT UNIQUE NOT NULL,
      email TEXT NOT NULL,
      password_hash TEXT,
      phone TEXT DEFAULT '',
      telegram_chat_id TEXT DEFAULT '',
      two_fa_enabled INT DEFAULT 0,
      two_fa_channel TEXT DEFAULT 'whatsapp',
      avatar TEXT DEFAULT '',
      cover TEXT DEFAULT '',
      bio TEXT DEFAULT '',
      location TEXT DEFAULT '',
      website TEXT DEFAULT '',
      gender TEXT DEFAULT 'Prefer not to say',
      created_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_follows (
      follower_id TEXT NOT NULL,
      following_id TEXT NOT NULL,
      created_at BIGINT,
      PRIMARY KEY (follower_id, following_id)
    );
    CREATE TABLE IF NOT EXISTS bondly_posts (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      content TEXT DEFAULT '',
      media_url TEXT DEFAULT '',
      media_type TEXT DEFAULT '',
      category TEXT DEFAULT 'post',
      shared_post_id TEXT DEFAULT NULL,
      shares_count INT DEFAULT 0,
      created_at BIGINT,
      updated_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_post_reactions (
      post_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      created_at BIGINT,
      PRIMARY KEY (post_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS bondly_comments (
      id TEXT PRIMARY KEY,
      post_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      parent_id TEXT DEFAULT NULL,
      content TEXT NOT NULL,
      created_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_comment_reactions (
      comment_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      created_at BIGINT,
      PRIMARY KEY (comment_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS bondly_stories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      media_url TEXT DEFAULT '',
      media_type TEXT NOT NULL,
      text_content TEXT DEFAULT '',
      bg_color TEXT DEFAULT '',
      created_at BIGINT,
      expires_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_story_reactions (
      id TEXT PRIMARY KEY,
      story_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      type TEXT NOT NULL,
      created_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_story_replies (
      id TEXT PRIMARY KEY,
      story_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      content TEXT NOT NULL,
      created_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_messages (
      id TEXT PRIMARY KEY,
      sender_id TEXT NOT NULL,
      receiver_id TEXT NOT NULL,
      content TEXT DEFAULT '',
      media_url TEXT DEFAULT '',
      media_type TEXT DEFAULT '',
      reply_to_id TEXT DEFAULT NULL,
      reaction TEXT DEFAULT '',
      is_read INT DEFAULT 0,
      edited_at BIGINT DEFAULT NULL,
      is_forwarded INT DEFAULT 0,
      deleted_for_sender INT DEFAULT 0,
      deleted_for_receiver INT DEFAULT 0,
      deleted_for_everyone INT DEFAULT 0,
      created_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_notifications (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      type TEXT NOT NULL,
      entity_id TEXT DEFAULT '',
      message TEXT NOT NULL,
      is_read INT DEFAULT 0,
      created_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_user_settings (
      user_id TEXT PRIMARY KEY,
      is_private INT DEFAULT 0,
      show_activity_status INT DEFAULT 1,
      allow_story_replies INT DEFAULT 1,
      allow_sharing INT DEFAULT 1,
      allow_tags INT DEFAULT 1,
      comment_audience TEXT DEFAULT 'everyone',
      hidden_words TEXT DEFAULT '',
      notif_likes INT DEFAULT 1,
      notif_comments INT DEFAULT 1,
      notif_follows INT DEFAULT 1,
      notif_messages INT DEFAULT 1,
      language TEXT DEFAULT 'English',
      theme TEXT DEFAULT 'system',
      updated_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_user_relations (
      user_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      type TEXT NOT NULL,
      created_at BIGINT,
      PRIMARY KEY (user_id, target_id, type)
    );
    CREATE TABLE IF NOT EXISTS bondly_baileys_auth (
      filename TEXT PRIMARY KEY,
      content TEXT NOT NULL,
      updated_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT DEFAULT '',
      creator_id TEXT NOT NULL,
      created_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_group_members (
      group_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      role TEXT DEFAULT 'member',
      joined_at BIGINT,
      PRIMARY KEY (group_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS bondly_group_messages (
      id TEXT PRIMARY KEY,
      group_id TEXT NOT NULL,
      sender_id TEXT NOT NULL,
      content TEXT DEFAULT '',
      poll_question TEXT DEFAULT '',
      poll_options TEXT DEFAULT '',
      poll_votes TEXT DEFAULT '{}',
      created_at BIGINT
    );
    CREATE TABLE IF NOT EXISTS bondly_deleted_data_archive (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      original_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      original_created_at BIGINT DEFAULT 0,
      deleted_at BIGINT NOT NULL
    );
  `);

  const alterCols = [
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS password_hash TEXT`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS phone TEXT DEFAULT ''`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT DEFAULT ''`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS two_fa_enabled INT DEFAULT 0`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS two_fa_channel TEXT DEFAULT 'whatsapp'`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS cover TEXT DEFAULT ''`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS location TEXT DEFAULT ''`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS website TEXT DEFAULT ''`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS gender TEXT DEFAULT 'Prefer not to say'`,
    `ALTER TABLE bondly_posts ADD COLUMN IF NOT EXISTS shared_post_id TEXT DEFAULT NULL`,
    `ALTER TABLE bondly_posts ADD COLUMN IF NOT EXISTS updated_at BIGINT`,
    `ALTER TABLE bondly_messages ADD COLUMN IF NOT EXISTS edited_at BIGINT DEFAULT NULL`,
    `ALTER TABLE bondly_messages ADD COLUMN IF NOT EXISTS is_forwarded INT DEFAULT 0`,
    `ALTER TABLE bondly_messages ADD COLUMN IF NOT EXISTS deleted_for_sender INT DEFAULT 0`,
    `ALTER TABLE bondly_messages ADD COLUMN IF NOT EXISTS deleted_for_receiver INT DEFAULT 0`,
    `ALTER TABLE bondly_messages ADD COLUMN IF NOT EXISTS deleted_for_everyone INT DEFAULT 0`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS verified_human INT DEFAULT 0`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS radar_opt_in INT DEFAULT 0`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS city TEXT DEFAULT ''`,
    `ALTER TABLE bondly_posts ADD COLUMN IF NOT EXISTS scheduled_at BIGINT DEFAULT NULL`,
    `ALTER TABLE bondly_posts ADD COLUMN IF NOT EXISTS collab_user_id TEXT DEFAULT NULL`,
    `ALTER TABLE bondly_posts ADD COLUMN IF NOT EXISTS ama_question TEXT DEFAULT ''`,
    `ALTER TABLE bondly_user_settings ADD COLUMN IF NOT EXISTS quiet_mode INT DEFAULT 0`,
    `ALTER TABLE bondly_user_settings ADD COLUMN IF NOT EXISTS feed_weights TEXT DEFAULT '{"closeFriends":50,"following":30,"explore":20}'`
  ];
  for (const sql of alterCols) {
    await p.query(sql).catch(() => {});
  }

  const pgIndexes = [
    'CREATE INDEX IF NOT EXISTS idx_pg_users_phone ON bondly_users(phone)',
    'CREATE INDEX IF NOT EXISTS idx_pg_users_tg ON bondly_users(telegram_chat_id)',
    'CREATE INDEX IF NOT EXISTS idx_pg_users_username_lower ON bondly_users(LOWER(username))',
    'CREATE INDEX IF NOT EXISTS idx_pg_posts_user_created ON bondly_posts(user_id, created_at DESC)',
    'CREATE INDEX IF NOT EXISTS idx_pg_messages_pair ON bondly_messages(sender_id, receiver_id, created_at)',
    'CREATE INDEX IF NOT EXISTS idx_pg_notif_user ON bondly_notifications(user_id, is_read, created_at DESC)'
  ];
  for (const idx of pgIndexes) {
    await p.query(idx).catch(() => {});
  }
}

async function syncUserToPg(user) {
  const p = getSqlPool();
  if (!p || !user) return;
  try {
    await p.query(
      `INSERT INTO bondly_users (id, name, username, email, password_hash, phone, telegram_chat_id, two_fa_enabled, two_fa_channel, avatar, cover, bio, location, website, gender, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)
       ON CONFLICT (id) DO UPDATE SET
         username = EXCLUDED.username,
         name = EXCLUDED.name,
         password_hash = COALESCE(EXCLUDED.password_hash, bondly_users.password_hash),
         phone = EXCLUDED.phone,
         telegram_chat_id = EXCLUDED.telegram_chat_id,
         two_fa_enabled = EXCLUDED.two_fa_enabled,
         two_fa_channel = EXCLUDED.two_fa_channel,
         avatar = EXCLUDED.avatar,
         cover = EXCLUDED.cover,
         bio = EXCLUDED.bio,
         location = EXCLUDED.location,
         website = EXCLUDED.website,
         gender = EXCLUDED.gender`,
      [
        user.id, user.name, user.username, user.email, user.password_hash || null,
        user.phone || '', user.telegram_chat_id || '', user.two_fa_enabled ? 1 : 0,
        user.two_fa_channel || 'whatsapp', user.avatar || '', user.cover || '',
        user.bio || '', user.location || '', user.website || '',
        user.gender || 'Prefer not to say', user.created_at || Date.now()
      ]
    );
  } catch (err) {
    console.error('[Neon/PG] syncUser error:', err.message);
  }
}

async function syncPostToPg(post) {
  const p = getSqlPool();
  if (!p || !post) return;
  try {
    await p.query(
      `INSERT INTO bondly_posts (id, user_id, content, media_url, media_type, category, shared_post_id, shares_count, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
       ON CONFLICT (id) DO UPDATE SET
         content = EXCLUDED.content,
         shares_count = EXCLUDED.shares_count,
         updated_at = EXCLUDED.updated_at`,
      [
        post.id, post.user_id, post.content || '', post.media_url || '',
        post.media_type || '', post.category || 'post', post.shared_post_id || null,
        post.shares_count || 0, post.created_at || Date.now(),
        post.updated_at || post.created_at || Date.now()
      ]
    );
  } catch (err) {
    console.error('[Neon/PG] syncPost error:', err.message);
  }
}

async function deletePostFromPg(postId) {
  const p = getSqlPool();
  if (!p || !postId) return;
  try {
    await p.query('DELETE FROM bondly_posts WHERE id = $1', [postId]);
    await p.query('DELETE FROM bondly_comments WHERE post_id = $1', [postId]);
    await p.query('DELETE FROM bondly_post_reactions WHERE post_id = $1', [postId]);
  } catch (err) {
    console.error('[Neon/PG] deletePost error:', err.message);
  }
}

async function syncAllToPg() {
  const p = getSqlPool();
  if (!p || syncing) return;
  syncing = true;
  try {
    for (const u of db.prepare('SELECT * FROM users').all()) {
      await syncUserToPg(u);
    }
    for (const lp of db.prepare('SELECT * FROM posts').all()) {
      await syncPostToPg(lp);
    }

    for (const f of db.prepare('SELECT * FROM follows').all()) {
      await p.query(
        `INSERT INTO bondly_follows (follower_id, following_id, created_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`,
        [f.follower_id, f.following_id, f.created_at]
      );
    }
    for (const r of db.prepare('SELECT * FROM post_reactions').all()) {
      await p.query(
        `INSERT INTO bondly_post_reactions (post_id, user_id, type, created_at) VALUES ($1,$2,$3,$4)
         ON CONFLICT (post_id, user_id) DO UPDATE SET type = EXCLUDED.type`,
        [r.post_id, r.user_id, r.type, r.created_at]
      );
    }
    for (const c of db.prepare('SELECT * FROM comments').all()) {
      await p.query(
        `INSERT INTO bondly_comments (id, post_id, user_id, parent_id, content, created_at) VALUES ($1,$2,$3,$4,$5,$6)
         ON CONFLICT (id) DO UPDATE SET content = EXCLUDED.content`,
        [c.id, c.post_id, c.user_id, c.parent_id, c.content, c.created_at]
      );
    }
    for (const cr of db.prepare('SELECT * FROM comment_reactions').all()) {
      await p.query(
        `INSERT INTO bondly_comment_reactions (comment_id, user_id, type, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [cr.comment_id, cr.user_id, cr.type, cr.created_at]
      );
    }
    for (const s of db.prepare('SELECT * FROM stories').all()) {
      await p.query(
        `INSERT INTO bondly_stories (id, user_id, media_url, media_type, text_content, bg_color, created_at, expires_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (id) DO NOTHING`,
        [s.id, s.user_id, s.media_url, s.media_type, s.text_content, s.bg_color, s.created_at, s.expires_at]
      );
    }
    for (const sr of db.prepare('SELECT * FROM story_reactions').all()) {
      await p.query(
        `INSERT INTO bondly_story_reactions (id, story_id, user_id, type, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [sr.id, sr.story_id, sr.user_id, sr.type, sr.created_at]
      );
    }
    for (const rp of db.prepare('SELECT * FROM story_replies').all()) {
      await p.query(
        `INSERT INTO bondly_story_replies (id, story_id, user_id, content, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [rp.id, rp.story_id, rp.user_id, rp.content, rp.created_at]
      );
    }
    for (const m of db.prepare('SELECT * FROM messages').all()) {
      await p.query(
        `INSERT INTO bondly_messages (id, sender_id, receiver_id, content, media_url, media_type, reply_to_id, reaction, is_read, edited_at, is_forwarded, deleted_for_sender, deleted_for_receiver, deleted_for_everyone, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (id) DO UPDATE SET
           content = EXCLUDED.content, media_url = EXCLUDED.media_url, media_type = EXCLUDED.media_type,
           reaction = EXCLUDED.reaction, is_read = EXCLUDED.is_read,
           edited_at = EXCLUDED.edited_at, deleted_for_sender = EXCLUDED.deleted_for_sender,
           deleted_for_receiver = EXCLUDED.deleted_for_receiver, deleted_for_everyone = EXCLUDED.deleted_for_everyone`,
        [
          m.id, m.sender_id, m.receiver_id, m.content || '', m.media_url || '', m.media_type || '',
          m.reply_to_id || null, m.reaction || '', m.is_read ? 1 : 0, m.edited_at || null,
          m.is_forwarded ? 1 : 0, m.deleted_for_sender ? 1 : 0, m.deleted_for_receiver ? 1 : 0,
          m.deleted_for_everyone ? 1 : 0, m.created_at
        ]
      );
    }
    for (const n of db.prepare('SELECT * FROM notifications').all()) {
      await p.query(
        `INSERT INTO bondly_notifications (id, user_id, actor_id, type, entity_id, message, is_read, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET is_read = EXCLUDED.is_read`,
        [n.id, n.user_id, n.actor_id, n.type, n.entity_id || '', n.message, n.is_read ? 1 : 0, n.created_at]
      );
    }
    for (const d of db.prepare('SELECT * FROM deleted_data_archive').all()) {
      await p.query(
        `INSERT INTO bondly_deleted_data_archive (id, user_id, entity_type, original_id, payload, original_created_at, deleted_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO NOTHING`,
        [d.id, d.user_id, d.entity_type, d.original_id, d.payload, d.original_created_at || 0, d.deleted_at]
      );
    }
    for (const st of db.prepare('SELECT * FROM user_settings').all()) {
      await p.query(
        `INSERT INTO bondly_user_settings (user_id, is_private, show_activity_status, allow_story_replies, allow_sharing, allow_tags, comment_audience, hidden_words, notif_likes, notif_comments, notif_follows, notif_messages, language, theme, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         ON CONFLICT (user_id) DO UPDATE SET
           is_private = EXCLUDED.is_private, show_activity_status = EXCLUDED.show_activity_status,
           allow_story_replies = EXCLUDED.allow_story_replies, allow_sharing = EXCLUDED.allow_sharing,
           allow_tags = EXCLUDED.allow_tags, comment_audience = EXCLUDED.comment_audience,
           hidden_words = EXCLUDED.hidden_words, notif_likes = EXCLUDED.notif_likes,
           notif_comments = EXCLUDED.notif_comments, notif_follows = EXCLUDED.notif_follows,
           notif_messages = EXCLUDED.notif_messages, language = EXCLUDED.language,
           theme = EXCLUDED.theme, updated_at = EXCLUDED.updated_at`,
        [
          st.user_id, st.is_private ? 1 : 0, st.show_activity_status ? 1 : 0, st.allow_story_replies ? 1 : 0,
          st.allow_sharing ? 1 : 0, st.allow_tags ? 1 : 0, st.comment_audience || 'everyone',
          st.hidden_words || '', st.notif_likes ? 1 : 0, st.notif_comments ? 1 : 0,
          st.notif_follows ? 1 : 0, st.notif_messages ? 1 : 0, st.language || 'English',
          st.theme || 'system', st.updated_at || Date.now()
        ]
      );
    }
    for (const rel of db.prepare('SELECT * FROM user_relations').all()) {
      await p.query(
        `INSERT INTO bondly_user_relations (user_id, target_id, type, created_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [rel.user_id, rel.target_id, rel.type, rel.created_at]
      );
    }
    for (const g of db.prepare('SELECT * FROM groups').all()) {
      await p.query(
        `INSERT INTO bondly_groups (id, name, description, creator_id, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING`,
        [g.id, g.name, g.description || '', g.creator_id, g.created_at]
      );
    }
    for (const gm of db.prepare('SELECT * FROM group_members').all()) {
      await p.query(
        `INSERT INTO bondly_group_members (group_id, user_id, role, joined_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
        [gm.group_id, gm.user_id, gm.role || 'member', gm.joined_at]
      );
    }
    for (const gmsg of db.prepare('SELECT * FROM group_messages').all()) {
      await p.query(
        `INSERT INTO bondly_group_messages (id, group_id, sender_id, content, poll_question, poll_options, poll_votes, created_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (id) DO UPDATE SET poll_votes = EXCLUDED.poll_votes`,
        [gmsg.id, gmsg.group_id, gmsg.sender_id, gmsg.content || '', gmsg.poll_question || '', gmsg.poll_options || '', gmsg.poll_votes || '{}', gmsg.created_at]
      );
    }
  } catch (err) {
    console.error('[Neon/PG] syncAllToPg error:', err.message);
  } finally {
    syncing = false;
  }
}

function schedulePgSync() {
  if (!getSqlPool()) return;
  clearTimeout(syncTimer);
  syncTimer = setTimeout(() => {
    syncAllToPg().catch(() => {});
  }, 1200);
}

async function syncBaileysAuthToPg(authDir) {
  const p = getSqlPool();
  const fs = require('node:fs');
  const path = require('node:path');
  if (!p || !fs.existsSync(authDir)) return;
  try {
    const files = fs.readdirSync(authDir).filter((f) => f.endsWith('.json'));
    for (const file of files) {
      const fullPath = path.join(authDir, file);
      if (!fs.existsSync(fullPath)) continue;
      let content = '';
      try {
        content = fs.readFileSync(fullPath, 'utf8');
      } catch {
        continue;
      }
      await p.query(
        `INSERT INTO bondly_baileys_auth (filename, content, updated_at)
         VALUES ($1, $2, $3)
         ON CONFLICT (filename) DO UPDATE SET content = EXCLUDED.content, updated_at = EXCLUDED.updated_at`,
        [file, content, Date.now()]
      );
    }
  } catch (err) {
    console.error('[Neon/PG] syncBaileysAuth error:', err.message);
  }
}

async function restoreBaileysAuthFromPg(authDir) {
  const p = getSqlPool();
  const fs = require('node:fs');
  const path = require('node:path');
  if (!p) return false;
  try {
    const rows = (await p.query('SELECT filename, content FROM bondly_baileys_auth')).rows;
    if (rows.length === 0) return false;
    if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true });
    for (const r of rows) {
      fs.writeFileSync(path.join(authDir, r.filename), r.content, 'utf8');
    }
    return true;
  } catch {
    return false;
  }
}

async function clearBaileysAuthFromPg() {
  const p = getSqlPool();
  if (!p) return;
  try {
    await p.query('DELETE FROM bondly_baileys_auth');
  } catch {}
}

async function initCloudSql() {
  const p = getSqlPool();
  if (!p) return;
  try {
    await ensureTables(p);

    const userIdRemap = new Map();
    const mapUid = (uid) => userIdRemap.get(uid) || uid;

    // 1. Hydrate Users (preserve remote ID if username doesn't collide; else remap or replace seeded demo)
    const remoteUsers = (await p.query('SELECT * FROM bondly_users')).rows;
    const upsertLocalUser = db.prepare(`
      INSERT OR IGNORE INTO users (id, name, username, email, password_hash, phone, telegram_chat_id, two_fa_enabled, two_fa_channel, avatar, cover, bio, location, website, gender, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const u of remoteUsers) {
      const existing = db.prepare('SELECT id FROM users WHERE username = ?').get(u.username);
      if (existing) {
        userIdRemap.set(u.id, existing.id);
        continue;
      }
      if (u.password_hash) {
        try {
          upsertLocalUser.run(
            u.id, u.name, u.username, u.email, u.password_hash,
            u.phone || '', u.telegram_chat_id || '', u.two_fa_enabled ? 1 : 0,
            u.two_fa_channel || 'whatsapp', u.avatar || '', u.cover || '',
            u.bio || '', u.location || '', u.website || '', u.gender || 'Prefer not to say',
            Number(u.created_at) || Date.now()
          );
        } catch {}
      }
    }

    const validUserIds = new Set(db.prepare('SELECT id FROM users').all().map((r) => r.id));

    // 2. Hydrate Follows
    const remoteFollows = (await p.query('SELECT * FROM bondly_follows')).rows;
    const insFollow = db.prepare('INSERT OR IGNORE INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)');
    for (const f of remoteFollows) {
      const a = mapUid(f.follower_id);
      const b = mapUid(f.following_id);
      if (validUserIds.has(a) && validUserIds.has(b)) {
        try { insFollow.run(a, b, Number(f.created_at) || Date.now()); } catch {}
      }
    }

    // 3. Hydrate Posts
    const remotePosts = (await p.query('SELECT * FROM bondly_posts')).rows;
    const insPost = db.prepare(`
      INSERT OR IGNORE INTO posts (id, user_id, content, media_url, media_type, category, shared_post_id, shares_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const rp of remotePosts) {
      const uid = mapUid(rp.user_id);
      if (!validUserIds.has(uid)) continue;
      try {
        insPost.run(
          rp.id, uid, rp.content || '', rp.media_url || '', rp.media_type || '',
          rp.category || 'post', rp.shared_post_id || null, rp.shares_count || 0,
          Number(rp.created_at) || Date.now(), Number(rp.updated_at || rp.created_at) || Date.now()
        );
      } catch {}
    }

    const validPostIds = new Set(db.prepare('SELECT id FROM posts').all().map((r) => r.id));

    // 4. Hydrate Post Reactions & Comments
    const insReact = db.prepare('INSERT OR IGNORE INTO post_reactions (post_id, user_id, type, created_at) VALUES (?, ?, ?, ?)');
    for (const r of (await p.query('SELECT * FROM bondly_post_reactions')).rows) {
      const uid = mapUid(r.user_id);
      if (validPostIds.has(r.post_id) && validUserIds.has(uid)) {
        try { insReact.run(r.post_id, uid, r.type, Number(r.created_at) || Date.now()); } catch {}
      }
    }

    const insComment = db.prepare('INSERT OR IGNORE INTO comments (id, post_id, user_id, parent_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const c of (await p.query('SELECT * FROM bondly_comments')).rows) {
      const uid = mapUid(c.user_id);
      if (validPostIds.has(c.post_id) && validUserIds.has(uid)) {
        try { insComment.run(c.id, c.post_id, uid, c.parent_id || null, c.content, Number(c.created_at) || Date.now()); } catch {}
      }
    }

    const insCommReact = db.prepare('INSERT OR IGNORE INTO comment_reactions (comment_id, user_id, type, created_at) VALUES (?, ?, ?, ?)');
    for (const cr of (await p.query('SELECT * FROM bondly_comment_reactions')).rows) {
      const uid = mapUid(cr.user_id);
      if (validUserIds.has(uid)) {
        try { insCommReact.run(cr.comment_id, uid, cr.type, Number(cr.created_at) || Date.now()); } catch {}
      }
    }

    // 5. Hydrate Stories, Reactions, Replies
    const insStory = db.prepare('INSERT OR IGNORE INTO stories (id, user_id, media_url, media_type, text_content, bg_color, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const s of (await p.query('SELECT * FROM bondly_stories')).rows) {
      const uid = mapUid(s.user_id);
      if (validUserIds.has(uid)) {
        try { insStory.run(s.id, uid, s.media_url || '', s.media_type, s.text_content || '', s.bg_color || '', Number(s.created_at) || Date.now(), Number(s.expires_at) || Date.now()); } catch {}
      }
    }
    const insStoryReact = db.prepare('INSERT OR IGNORE INTO story_reactions (id, story_id, user_id, type, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const sr of (await p.query('SELECT * FROM bondly_story_reactions')).rows) {
      const uid = mapUid(sr.user_id);
      if (validUserIds.has(uid)) {
        try { insStoryReact.run(sr.id, sr.story_id, uid, sr.type, Number(sr.created_at) || Date.now()); } catch {}
      }
    }
    const insStoryReply = db.prepare('INSERT OR IGNORE INTO story_replies (id, story_id, user_id, content, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const srp of (await p.query('SELECT * FROM bondly_story_replies')).rows) {
      const uid = mapUid(srp.user_id);
      if (validUserIds.has(uid)) {
        try { insStoryReply.run(srp.id, srp.story_id, uid, srp.content, Number(srp.created_at) || Date.now()); } catch {}
      }
    }

    // 6. Hydrate Messages
    const insMsg = db.prepare(`
      INSERT OR IGNORE INTO messages (id, sender_id, receiver_id, content, media_url, media_type, reply_to_id, reaction, is_read, edited_at, is_forwarded, deleted_for_sender, deleted_for_receiver, deleted_for_everyone, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const m of (await p.query('SELECT * FROM bondly_messages')).rows) {
      const s = mapUid(m.sender_id);
      const r = mapUid(m.receiver_id);
      if (validUserIds.has(s) && validUserIds.has(r)) {
        try {
          insMsg.run(
            m.id, s, r, m.content || '', m.media_url || '', m.media_type || '',
            m.reply_to_id || null, m.reaction || '', m.is_read ? 1 : 0,
            m.edited_at ? Number(m.edited_at) : null, m.is_forwarded ? 1 : 0,
            m.deleted_for_sender ? 1 : 0, m.deleted_for_receiver ? 1 : 0,
            m.deleted_for_everyone ? 1 : 0, Number(m.created_at) || Date.now()
          );
        } catch {}
      }
    }

    // 7. Hydrate Notifications
    const insNotif = db.prepare('INSERT OR IGNORE INTO notifications (id, user_id, actor_id, type, entity_id, message, is_read, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const n of (await p.query('SELECT * FROM bondly_notifications')).rows) {
      const u = mapUid(n.user_id);
      const a = mapUid(n.actor_id);
      if (validUserIds.has(u) && validUserIds.has(a)) {
        try { insNotif.run(n.id, u, a, n.type, n.entity_id || '', n.message, n.is_read ? 1 : 0, Number(n.created_at) || Date.now()); } catch {}
      }
    }

    // 7b. Hydrate Deleted Data Archive (for Request All Data export)
    const insArch = db.prepare('INSERT OR IGNORE INTO deleted_data_archive (id, user_id, entity_type, original_id, payload, original_created_at, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const d of (await p.query('SELECT * FROM bondly_deleted_data_archive')).rows) {
      const u = mapUid(d.user_id);
      if (validUserIds.has(u)) {
        try { insArch.run(d.id, u, d.entity_type, d.original_id, d.payload, Number(d.original_created_at) || 0, Number(d.deleted_at) || Date.now()); } catch {}
      }
    }

    // 8. Hydrate Settings & Relations
    const insSet = db.prepare(`
      INSERT OR IGNORE INTO user_settings (user_id, is_private, show_activity_status, allow_story_replies, allow_sharing, allow_tags, comment_audience, hidden_words, notif_likes, notif_comments, notif_follows, notif_messages, language, theme, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const st of (await p.query('SELECT * FROM bondly_user_settings')).rows) {
      const uid = mapUid(st.user_id);
      if (validUserIds.has(uid)) {
        try {
          insSet.run(
            uid, st.is_private ? 1 : 0, st.show_activity_status ? 1 : 0, st.allow_story_replies ? 1 : 0,
            st.allow_sharing ? 1 : 0, st.allow_tags ? 1 : 0, st.comment_audience || 'everyone',
            st.hidden_words || '', st.notif_likes ? 1 : 0, st.notif_comments ? 1 : 0,
            st.notif_follows ? 1 : 0, st.notif_messages ? 1 : 0, st.language || 'English',
            st.theme || 'system', Number(st.updated_at) || Date.now()
          );
        } catch {}
      }
    }

    const insRel = db.prepare('INSERT OR IGNORE INTO user_relations (user_id, target_id, type, created_at) VALUES (?, ?, ?, ?)');
    for (const rel of (await p.query('SELECT * FROM bondly_user_relations')).rows) {
      const u = mapUid(rel.user_id);
      const t = mapUid(rel.target_id);
      if (validUserIds.has(u) && validUserIds.has(t)) {
        try { insRel.run(u, t, rel.type, Number(rel.created_at) || Date.now()); } catch {}
      }
    }

    const insGroup = db.prepare('INSERT OR IGNORE INTO groups (id, name, description, creator_id, created_at) VALUES (?, ?, ?, ?, ?)');
    for (const g of (await p.query('SELECT * FROM bondly_groups')).rows) {
      const c = mapUid(g.creator_id);
      if (validUserIds.has(c)) {
        try { insGroup.run(g.id, g.name, g.description || '', c, Number(g.created_at) || Date.now()); } catch {}
      }
    }
    const insGM = db.prepare('INSERT OR IGNORE INTO group_members (group_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)');
    for (const gm of (await p.query('SELECT * FROM bondly_group_members')).rows) {
      const u = mapUid(gm.user_id);
      if (validUserIds.has(u)) {
        try { insGM.run(gm.group_id, u, gm.role || 'member', Number(gm.joined_at) || Date.now()); } catch {}
      }
    }
    const insGMsg = db.prepare('INSERT OR IGNORE INTO group_messages (id, group_id, sender_id, content, poll_question, poll_options, poll_votes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    for (const gmsg of (await p.query('SELECT * FROM bondly_group_messages')).rows) {
      const s = mapUid(gmsg.sender_id);
      if (validUserIds.has(s)) {
        try { insGMsg.run(gmsg.id, gmsg.group_id, s, gmsg.content || '', gmsg.poll_question || '', gmsg.poll_options || '', gmsg.poll_votes || '{}', Number(gmsg.created_at) || Date.now()); } catch {}
      }
    }

    // Push any local seeded/new records back to Neon.tech
    await syncAllToPg();
    console.log(`[Neon/PG] Full database hydrated & synced (${validUserIds.size} users, ${validPostIds.size} posts)`);
  } catch (err) {
    console.error('[Neon/PG] initCloudSql error:', err.message);
  }
}

async function wipeAllAppDataFromPg() {
  const p = getSqlPool();
  if (!p) return { pgWiped: false };
  const pgTables = [
    'bondly_deleted_data_archive',
    'bondly_group_messages',
    'bondly_group_members',
    'bondly_groups',
    'bondly_channel_posts',
    'bondly_channels',
    'bondly_chat_locks',
    'bondly_notes',
    'bondly_user_settings',
    'bondly_notifications',
    'bondly_messages',
    'bondly_story_replies',
    'bondly_story_reactions',
    'bondly_stories',
    'bondly_comment_reactions',
    'bondly_comments',
    'bondly_post_reactions',
    'bondly_posts',
    'bondly_follows',
    'bondly_users'
  ];
  for (const tbl of pgTables) {
    await p.query(`DELETE FROM ${tbl}`).catch(() => {});
  }
  return { pgWiped: true };
}

async function deleteMessageFromPg(messageId) {
  const p = getSqlPool();
  if (!p || !messageId) return;
  try {
    await p.query('DELETE FROM bondly_messages WHERE id = $1', [messageId]);
  } catch (err) {
    console.error('[Neon/PG] deleteMessage error:', err.message);
  }
}

async function syncMessageToPg(m) {
  const p = getSqlPool();
  if (!p || !m) return;
  try {
    await p.query(
      `INSERT INTO bondly_messages (id, sender_id, receiver_id, content, media_url, media_type, reply_to_id, reaction, is_read, edited_at, is_forwarded, deleted_for_sender, deleted_for_receiver, deleted_for_everyone, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (id) DO UPDATE SET
         content = EXCLUDED.content, media_url = EXCLUDED.media_url, media_type = EXCLUDED.media_type,
         reaction = EXCLUDED.reaction, is_read = EXCLUDED.is_read,
         edited_at = EXCLUDED.edited_at, deleted_for_sender = EXCLUDED.deleted_for_sender,
         deleted_for_receiver = EXCLUDED.deleted_for_receiver, deleted_for_everyone = EXCLUDED.deleted_for_everyone`,
      [
        m.id, m.sender_id, m.receiver_id, m.content || '', m.media_url || '', m.media_type || '',
        m.reply_to_id || null, m.reaction || '', m.is_read ? 1 : 0, m.edited_at || null,
        m.is_forwarded ? 1 : 0, m.deleted_for_sender ? 1 : 0, m.deleted_for_receiver ? 1 : 0,
        m.deleted_for_everyone ? 1 : 0, m.created_at
      ]
    );
  } catch (err) {
    console.error('[Neon/PG] syncMessage error:', err.message);
  }
}

async function clearChatInPg(userId, peerId) {
  const p = getSqlPool();
  if (!p) return;
  try {
    await p.query('UPDATE bondly_messages SET deleted_for_sender = 1 WHERE sender_id = $1 AND receiver_id = $2', [userId, peerId]);
    await p.query('UPDATE bondly_messages SET deleted_for_receiver = 1 WHERE sender_id = $1 AND receiver_id = $2', [peerId, userId]);
  } catch {}
}

async function deleteStoryFromPg(storyId) {
  const p = getSqlPool();
  if (!p || !storyId) return;
  try {
    await p.query('DELETE FROM bondly_story_replies WHERE story_id = $1', [storyId]);
    await p.query('DELETE FROM bondly_story_reactions WHERE story_id = $1', [storyId]);
    await p.query('DELETE FROM bondly_stories WHERE id = $1', [storyId]);
  } catch (err) {
    console.error('[Neon/PG] deleteStory error:', err.message);
  }
}

module.exports = {
  getSqlPool,
  initCloudSql,
  syncUserToPg,
  syncPostToPg,
  deletePostFromPg,
  deleteStoryFromPg,
  deleteMessageFromPg,
  syncMessageToPg,
  clearChatInPg,
  syncAllToPg,
  schedulePgSync,
  syncBaileysAuthToPg,
  restoreBaileysAuthFromPg,
  clearBaileysAuthFromPg,
  wipeAllAppDataFromPg
};
