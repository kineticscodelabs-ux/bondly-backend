const { Pool } = require('pg');
const db = require('../db');

let pool = null;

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
      created_at BIGINT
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
  `);

  // Safe column additions if tables already existed from earlier schema
  const alterCols = [
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS password_hash TEXT`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS phone TEXT DEFAULT ''`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS telegram_chat_id TEXT DEFAULT ''`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS two_fa_enabled INT DEFAULT 0`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS two_fa_channel TEXT DEFAULT 'whatsapp'`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS cover TEXT DEFAULT ''`,
    `ALTER TABLE bondly_users ADD COLUMN IF NOT EXISTS location TEXT DEFAULT ''`,
    `ALTER TABLE bondly_posts ADD COLUMN IF NOT EXISTS shared_post_id TEXT DEFAULT NULL`,
    `ALTER TABLE bondly_posts ADD COLUMN IF NOT EXISTS updated_at BIGINT`
  ];
  for (const sql of alterCols) {
    await p.query(sql).catch(() => {});
  }
}

async function syncUserToPg(user) {
  const p = getSqlPool();
  if (!p || !user) return;
  try {
    await p.query(
      `INSERT INTO bondly_users (id, name, username, email, password_hash, phone, telegram_chat_id, two_fa_enabled, two_fa_channel, avatar, cover, bio, location, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
       ON CONFLICT (username) DO UPDATE SET
         name = EXCLUDED.name,
         password_hash = COALESCE(EXCLUDED.password_hash, bondly_users.password_hash),
         phone = EXCLUDED.phone,
         telegram_chat_id = EXCLUDED.telegram_chat_id,
         two_fa_enabled = EXCLUDED.two_fa_enabled,
         two_fa_channel = EXCLUDED.two_fa_channel,
         avatar = EXCLUDED.avatar,
         cover = EXCLUDED.cover,
         bio = EXCLUDED.bio,
         location = EXCLUDED.location`,
      [
        user.id,
        user.name,
        user.username,
        user.email,
        user.password_hash || null,
        user.phone || '',
        user.telegram_chat_id || '',
        user.two_fa_enabled ? 1 : 0,
        user.two_fa_channel || 'whatsapp',
        user.avatar || '',
        user.cover || '',
        user.bio || '',
        user.location || '',
        user.created_at || Date.now()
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
        post.id,
        post.user_id,
        post.content || '',
        post.media_url || '',
        post.media_type || '',
        post.category || 'post',
        post.shared_post_id || null,
        post.shares_count || 0,
        post.created_at || Date.now(),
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
  } catch (err) {
    console.error('[Neon/PG] deletePost error:', err.message);
  }
}

async function initCloudSql() {
  const p = getSqlPool();
  if (!p) return;
  try {
    await ensureTables(p);

    // 1. Hydrate local SQLite from Neon.tech (restores users/posts after ephemeral Render restarts)
    const remoteUsers = (await p.query('SELECT * FROM bondly_users')).rows;
    const upsertLocalUser = db.prepare(`
      INSERT OR IGNORE INTO users (id, name, username, email, password_hash, phone, telegram_chat_id, two_fa_enabled, two_fa_channel, avatar, cover, bio, location, website, gender, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const userIdRemap = new Map();

    for (const u of remoteUsers) {
      const existingByUsername = db.prepare('SELECT id FROM users WHERE username = ?').get(u.username);
      if (existingByUsername) {
        userIdRemap.set(u.id, existingByUsername.id);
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
    const remotePosts = (await p.query('SELECT * FROM bondly_posts')).rows;
    const upsertLocalPost = db.prepare(`
      INSERT OR IGNORE INTO posts (id, user_id, content, media_url, media_type, category, shared_post_id, shares_count, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const rp of remotePosts) {
      const targetUserId = userIdRemap.get(rp.user_id) || rp.user_id;
      if (!validUserIds.has(targetUserId)) continue;
      try {
        upsertLocalPost.run(
          rp.id, targetUserId, rp.content || '', rp.media_url || '',
          rp.media_type || '', rp.category || 'post', rp.shared_post_id || null,
          rp.shares_count || 0, Number(rp.created_at) || Date.now(),
          Number(rp.updated_at || rp.created_at) || Date.now()
        );
      } catch {}
    }

    // 2. Push any local users/posts (e.g. demo users) to Neon.tech
    const localUsers = db.prepare('SELECT * FROM users').all();
    for (const u of localUsers) {
      await syncUserToPg(u);
    }
    const localPosts = db.prepare('SELECT * FROM posts').all();
    for (const lp of localPosts) {
      await syncPostToPg(lp);
    }

    console.log(`[Neon/PG] Synced (${localUsers.length} users, ${localPosts.length} posts)`);
  } catch (err) {
    console.error('[Neon/PG] initCloudSql error:', err.message);
  }
}

module.exports = {
  getSqlPool,
  initCloudSql,
  syncUserToPg,
  syncPostToPg,
  deletePostFromPg
};
