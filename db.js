const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');
const bcrypt = require('bcryptjs');
const { v4: uuidv4 } = require('uuid');

const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir)) {
  fs.mkdirSync(dataDir, { recursive: true });
}

const dbPath = path.join(dataDir, 'socialsphere.db');
const db = new DatabaseSync(dbPath);

db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    username TEXT UNIQUE NOT NULL,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    avatar TEXT DEFAULT '',
    cover TEXT DEFAULT '',
    bio TEXT DEFAULT '',
    location TEXT DEFAULT '',
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS follows (
    follower_id TEXT NOT NULL,
    following_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (follower_id, following_id),
    FOREIGN KEY (follower_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (following_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS posts (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    content TEXT DEFAULT '',
    media_url TEXT DEFAULT '',
    media_type TEXT DEFAULT '',
    category TEXT DEFAULT 'post',
    shared_post_id TEXT DEFAULT NULL,
    shares_count INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS post_reactions (
    post_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (post_id, user_id),
    FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS comments (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    parent_id TEXT DEFAULT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS comment_reactions (
    comment_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (comment_id, user_id),
    FOREIGN KEY (comment_id) REFERENCES comments(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS stories (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    media_url TEXT DEFAULT '',
    media_type TEXT NOT NULL,
    text_content TEXT DEFAULT '',
    bg_color TEXT DEFAULT 'linear-gradient(135deg, #6366f1, #ec4899)',
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS story_reactions (
    id TEXT PRIMARY KEY,
    story_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS story_replies (
    id TEXT PRIMARY KEY,
    story_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (story_id) REFERENCES stories(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    sender_id TEXT NOT NULL,
    receiver_id TEXT NOT NULL,
    content TEXT DEFAULT '',
    media_url TEXT DEFAULT '',
    media_type TEXT DEFAULT '',
    reply_to_id TEXT DEFAULT NULL,
    reaction TEXT DEFAULT '',
    is_read INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (receiver_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    type TEXT NOT NULL,
    entity_id TEXT DEFAULT '',
    message TEXT NOT NULL,
    is_read INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (actor_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

// Safe migrations for existing databases
try {
  db.exec(`ALTER TABLE posts ADD COLUMN category TEXT DEFAULT 'post';`);
} catch {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN phone TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN telegram_chat_id TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN two_fa_enabled INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN two_fa_channel TEXT DEFAULT 'whatsapp';`);
} catch {}

try {
  db.exec(`ALTER TABLE users ADD COLUMN website TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN gender TEXT DEFAULT 'Prefer not to say';`);
} catch {}
try {
  db.exec(`ALTER TABLE messages ADD COLUMN edited_at INTEGER DEFAULT NULL;`);
} catch {}
try {
  db.exec(`ALTER TABLE messages ADD COLUMN is_forwarded INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE messages ADD COLUMN deleted_for_sender INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE messages ADD COLUMN deleted_for_receiver INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE messages ADD COLUMN deleted_for_everyone INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE messages ADD COLUMN is_vanish INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN verified_human INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN verified_at INTEGER DEFAULT NULL;`);
} catch {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN radar_opt_in INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE users ADD COLUMN city TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE posts ADD COLUMN scheduled_at INTEGER DEFAULT NULL;`);
} catch {}
try {
  db.exec(`ALTER TABLE posts ADD COLUMN collab_user_id TEXT DEFAULT NULL;`);
} catch {}
try {
  db.exec(`ALTER TABLE posts ADD COLUMN ama_question TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE user_settings ADD COLUMN quiet_mode INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE user_settings ADD COLUMN feed_weights TEXT DEFAULT '{"closeFriends":50,"following":30,"explore":20}';`);
} catch {}
try {
  db.exec(`ALTER TABLE groups ADD COLUMN max_members INTEGER DEFAULT 50;`);
} catch {}
try {
  db.exec(`ALTER TABLE groups ADD COLUMN pod_topic TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE posts ADD COLUMN is_trial INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE posts ADD COLUMN feeling TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE posts ADD COLUMN location_tag TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE posts ADD COLUMN media_urls TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE posts ADD COLUMN poll_question TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE posts ADD COLUMN poll_options TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE posts ADD COLUMN poll_votes TEXT DEFAULT '{}';`);
} catch {}
try {
  db.exec(`ALTER TABLE stories ADD COLUMN audience TEXT DEFAULT 'public';`);
} catch {}
try {
  db.exec(`ALTER TABLE stories ADD COLUMN sticker_poll_q TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE stories ADD COLUMN sticker_poll_opts TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE stories ADD COLUMN sticker_poll_votes TEXT DEFAULT '{}';`);
} catch {}
try {
  db.exec(`ALTER TABLE stories ADD COLUMN countdown_label TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE stories ADD COLUMN countdown_at INTEGER DEFAULT NULL;`);
} catch {}
try {
  db.exec(`ALTER TABLE stories ADD COLUMN link_url TEXT DEFAULT '';`);
} catch {}
try {
  db.exec(`ALTER TABLE messages ADD COLUMN view_once INTEGER DEFAULT 0;`);
} catch {}
try {
  db.exec(`ALTER TABLE messages ADD COLUMN viewed_at INTEGER DEFAULT NULL;`);
} catch {}

db.exec(`
  CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    post_id TEXT DEFAULT NULL,
    content TEXT NOT NULL,
    music_tag TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS chat_locks (
    user_id TEXT NOT NULL,
    peer_id TEXT NOT NULL,
    secret_code TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, peer_id),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    creator_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS channel_posts (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    content TEXT NOT NULL,
    question_prompt TEXT DEFAULT '',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (channel_id) REFERENCES channels(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    creator_id TEXT NOT NULL,
    title TEXT NOT NULL,
    city TEXT DEFAULT '',
    event_date TEXT NOT NULL,
    description TEXT DEFAULT '',
    attendees TEXT DEFAULT '[]',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS marketplace_items (
    id TEXT PRIMARY KEY,
    seller_id TEXT NOT NULL,
    title TEXT NOT NULL,
    price TEXT NOT NULL,
    city TEXT DEFAULT '',
    image_url TEXT DEFAULT '',
    description TEXT DEFAULT '',
    votes TEXT DEFAULT '[]',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (seller_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS golden_passes (
    code TEXT PRIMARY KEY,
    creator_id TEXT NOT NULL,
    used_by TEXT DEFAULT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS user_settings (
    user_id TEXT PRIMARY KEY,
    is_private INTEGER DEFAULT 0,
    show_activity_status INTEGER DEFAULT 1,
    allow_story_replies INTEGER DEFAULT 1,
    allow_sharing INTEGER DEFAULT 1,
    allow_tags INTEGER DEFAULT 1,
    comment_audience TEXT DEFAULT 'everyone',
    hidden_words TEXT DEFAULT '',
    notif_likes INTEGER DEFAULT 1,
    notif_comments INTEGER DEFAULT 1,
    notif_follows INTEGER DEFAULT 1,
    notif_messages INTEGER DEFAULT 1,
    quiet_mode INTEGER DEFAULT 0,
    feed_weights TEXT DEFAULT '{"closeFriends":50,"following":30,"explore":20}',
    language TEXT DEFAULT 'English',
    theme TEXT DEFAULT 'light',
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS user_relations (
    user_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    type TEXT NOT NULL, -- 'close_friend' | 'blocked' | 'restricted'
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, target_id, type),
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (target_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    creator_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (creator_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS group_members (
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT DEFAULT 'member',
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (group_id, user_id),
    FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS group_messages (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    content TEXT DEFAULT '',
    poll_question TEXT DEFAULT '',
    poll_options TEXT DEFAULT '',
    poll_votes TEXT DEFAULT '{}',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (group_id) REFERENCES groups(id) ON DELETE CASCADE,
    FOREIGN KEY (sender_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS live_streams (
    id TEXT PRIMARY KEY,
    host_id TEXT NOT NULL,
    title TEXT NOT NULL,
    audience TEXT DEFAULT 'public',
    is_active INTEGER DEFAULT 1,
    viewer_count INTEGER DEFAULT 0,
    started_at INTEGER NOT NULL,
    ended_at INTEGER DEFAULT NULL,
    FOREIGN KEY (host_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);

db.exec(`
  CREATE TABLE IF NOT EXISTS otp_codes (
    id TEXT PRIMARY KEY,
    user_id TEXT DEFAULT NULL,
    channel TEXT NOT NULL,
    target TEXT NOT NULL,
    purpose TEXT NOT NULL,
    code TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used INTEGER DEFAULT 0,
    created_at INTEGER NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_telemetry_events (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    event_type TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT DEFAULT '',
    dwell_ms INTEGER DEFAULT 0,
    watch_pct REAL DEFAULT 0,
    scroll_velocity REAL DEFAULT 0,
    mood_context TEXT DEFAULT '',
    metadata_json TEXT DEFAULT '{}',
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS idx_telemetry_user_time ON user_telemetry_events(user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_telemetry_entity ON user_telemetry_events(entity_type, entity_id);

  CREATE TABLE IF NOT EXISTS user_ml_profiles (
    user_id TEXT PRIMARY KEY,
    topic_weights_json TEXT DEFAULT '{}',
    creator_weights_json TEXT DEFAULT '{}',
    mood_scores_json TEXT DEFAULT '{"chill":1,"hyped":1,"funny":1,"deep":1,"focus":1,"inspire":1}',
    suppressed_topics_json TEXT DEFAULT '{}',
    active_mood TEXT DEFAULT 'auto',
    inferred_mood TEXT DEFAULT 'chill',
    dopamine_mode TEXT DEFAULT 'balanced',
    avg_dwell_ms REAL DEFAULT 0,
    avg_scroll_velocity REAL DEFAULT 0,
    skip_rate REAL DEFAULT 0,
    total_signals INTEGER DEFAULT 0,
    personalization_enabled INTEGER DEFAULT 1,
    last_learned_at INTEGER DEFAULT 0,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS post_ml_metadata (
    post_id TEXT PRIMARY KEY,
    topics_json TEXT DEFAULT '["general"]',
    mood TEXT DEFAULT 'chill',
    energy_score REAL DEFAULT 0.5,
    arousal_score REAL DEFAULT 0.4,
    pace TEXT DEFAULT 'medium',
    computed_at INTEGER NOT NULL,
    FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
  );
`);

// Safe migrations for post_ml_metadata, user_ml_profiles, and posts columns
for (const col of [
  'ALTER TABLE post_ml_metadata ADD COLUMN arousal_score REAL DEFAULT 0.4',
  "ALTER TABLE post_ml_metadata ADD COLUMN pace TEXT DEFAULT 'medium'",
  "ALTER TABLE post_ml_metadata ADD COLUMN embedding_json TEXT DEFAULT '[]'",
  "ALTER TABLE post_ml_metadata ADD COLUMN vec_hash_64 TEXT DEFAULT '[]'",
  "ALTER TABLE post_ml_metadata ADD COLUMN vec_neural_768 TEXT DEFAULT '[]'",
  "ALTER TABLE user_ml_profiles ADD COLUMN rl_state_json TEXT DEFAULT '{}'",
  'ALTER TABLE user_ml_profiles ADD COLUMN frustration_threshold REAL DEFAULT 0.72',
  "ALTER TABLE user_ml_profiles ADD COLUMN ab_variant TEXT DEFAULT 'control'",
  "ALTER TABLE user_ml_profiles ADD COLUMN user_embedding_json TEXT DEFAULT '[]'",
  "ALTER TABLE user_ml_profiles ADD COLUMN user_vec_hash_64 TEXT DEFAULT '[]'",
  "ALTER TABLE user_ml_profiles ADD COLUMN user_vec_neural_768 TEXT DEFAULT '[]'",
  'ALTER TABLE user_ml_profiles ADD COLUMN action_weights_json TEXT DEFAULT \'{"wWatch":5.0,"wDmShare":4.5,"wComment":3.2,"wLike":1.2,"wSkip":4.2}\'',
  'ALTER TABLE user_ml_profiles ADD COLUMN model_version INTEGER DEFAULT 1',
  'ALTER TABLE posts ADD COLUMN boost_factor REAL DEFAULT 1.0',
  'ALTER TABLE posts ADD COLUMN is_pinned INTEGER DEFAULT 0',
  'ALTER TABLE posts ADD COLUMN pin_order INTEGER DEFAULT 0',
  "ALTER TABLE posts ADD COLUMN music_json TEXT DEFAULT ''",
  "ALTER TABLE stories ADD COLUMN music_json TEXT DEFAULT ''",
  "ALTER TABLE stories ADD COLUMN layout_json TEXT DEFAULT ''",
  "ALTER TABLE user_settings ADD COLUMN quiet_mode INTEGER DEFAULT 0",
  'ALTER TABLE user_settings ADD COLUMN feed_weights TEXT DEFAULT \'{"closeFriends":50,"following":30,"explore":20}\'',
  "ALTER TABLE groups ADD COLUMN max_members INTEGER DEFAULT 50",
  "ALTER TABLE groups ADD COLUMN pod_topic TEXT DEFAULT ''",
  "ALTER TABLE notes ADD COLUMN media_url TEXT DEFAULT ''",
  "ALTER TABLE notes ADD COLUMN media_type TEXT DEFAULT ''",
  "ALTER TABLE notes ADD COLUMN file_name TEXT DEFAULT ''",
  "ALTER TABLE notes ADD COLUMN files_json TEXT DEFAULT ''",
  "ALTER TABLE group_messages ADD COLUMN media_url TEXT DEFAULT ''",
  "ALTER TABLE group_messages ADD COLUMN media_type TEXT DEFAULT ''",
  "ALTER TABLE group_messages ADD COLUMN file_name TEXT DEFAULT ''"
]) {
  try { db.exec(col); } catch {}
}

// Performance indexes for fast, lag-free lookups
const INDEX_STATEMENTS = [
  'CREATE INDEX IF NOT EXISTS idx_users_username_lower ON users(LOWER(username))',
  'CREATE INDEX IF NOT EXISTS idx_users_phone ON users(phone)',
  'CREATE INDEX IF NOT EXISTS idx_users_telegram ON users(telegram_chat_id)',
  'CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_posts_user_created ON posts(user_id, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_posts_cat_created ON posts(category, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_posts_created ON posts(created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_comments_post_created ON comments(post_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_follows_following ON follows(following_id)',
  'CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, receiver_id, created_at)',
  'CREATE INDEX IF NOT EXISTS idx_messages_unread ON messages(receiver_id, is_read)',
  'CREATE INDEX IF NOT EXISTS idx_stories_expires ON stories(expires_at, user_id)',
  'CREATE INDEX IF NOT EXISTS idx_notifications_user ON notifications(user_id, is_read, created_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_otp_lookup ON otp_codes(channel, target, purpose, used, expires_at)'
];
for (const idxSql of INDEX_STATEMENTS) {
  try { db.exec(idxSql); } catch {}
}

// Chunked search index tables for instant prefix/token search without full-table LIKE scans
db.exec(`
  CREATE TABLE IF NOT EXISTS user_search_chunks (
    chunk TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (chunk, user_id)
  );
  CREATE TABLE IF NOT EXISTS post_search_chunks (
    chunk TEXT NOT NULL,
    post_id TEXT NOT NULL,
    PRIMARY KEY (chunk, post_id)
  );
  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS idx_push_user ON push_subscriptions(user_id);
  CREATE TABLE IF NOT EXISTS deleted_data_archive (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    original_id TEXT NOT NULL,
    payload TEXT NOT NULL,
    original_created_at INTEGER DEFAULT 0,
    deleted_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_deleted_archive_user ON deleted_data_archive(user_id, deleted_at DESC);
  CREATE TABLE IF NOT EXISTS saved_posts (
    user_id TEXT NOT NULL,
    post_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (user_id, post_id)
  );
  CREATE TABLE IF NOT EXISTS reports (
    id TEXT PRIMARY KEY,
    reporter_id TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    reason TEXT NOT NULL,
    status TEXT DEFAULT 'open',
    created_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS follow_requests (
    requester_id TEXT NOT NULL,
    target_id TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (requester_id, target_id),
    FOREIGN KEY (requester_id) REFERENCES users(id) ON DELETE CASCADE,
    FOREIGN KEY (target_id) REFERENCES users(id) ON DELETE CASCADE
  );
`);
try { db.exec('ALTER TABLE users ADD COLUMN last_seen INTEGER DEFAULT 0'); } catch {}
try { db.exec('ALTER TABLE posts ADD COLUMN is_archived INTEGER DEFAULT 0'); } catch {}
try { db.exec('ALTER TABLE posts ADD COLUMN audience TEXT DEFAULT \'public\''); } catch {}
try { db.exec('ALTER TABLE posts ADD COLUMN audience_users TEXT DEFAULT \'[]\''); } catch {}
try { db.exec('ALTER TABLE stories ADD COLUMN is_archived INTEGER DEFAULT 0'); } catch {}
try { db.exec('ALTER TABLE stories ADD COLUMN audience TEXT DEFAULT \'public\''); } catch {}
try { db.exec('ALTER TABLE stories ADD COLUMN audience_users TEXT DEFAULT \'[]\''); } catch {}

function buildSearchChunks(text) {
  const words = String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  const chunks = new Set();
  for (const w of words) {
    if (w.length < 2) continue;
    const maxLen = Math.min(w.length, 14);
    for (let len = 2; len <= maxLen; len++) {
      chunks.add(w.slice(0, len));
      if (chunks.size >= 45) return Array.from(chunks);
    }
    if (w.length > 14) chunks.add(w);
  }
  return Array.from(chunks);
}

function indexUserSearchChunks(user) {
  if (!user?.id) return;
  try {
    db.prepare('DELETE FROM user_search_chunks WHERE user_id = ?').run(user.id);
    const chunks = buildSearchChunks(`${user.username || ''} ${user.name || ''} ${user.bio || ''} ${user.location || ''}`);
    const ins = db.prepare('INSERT OR IGNORE INTO user_search_chunks (chunk, user_id) VALUES (?, ?)');
    for (const c of chunks) {
      ins.run(c, user.id);
    }
  } catch {}
}

function indexPostSearchChunks(post) {
  if (!post?.id) return;
  try {
    db.prepare('DELETE FROM post_search_chunks WHERE post_id = ?').run(post.id);
    const chunks = buildSearchChunks(`${post.content || ''} ${post.feeling || ''} ${post.location_tag || ''}`);
    const ins = db.prepare('INSERT OR IGNORE INTO post_search_chunks (chunk, post_id) VALUES (?, ?)');
    for (const c of chunks) {
      ins.run(c, post.id);
    }
  } catch {}
}

// Normalize existing rows so videos -> 'vibe' and text-only non-shared -> 'fragment'
db.exec(`
  UPDATE posts SET category = 'vibe' WHERE media_type = 'video' AND (category IS NULL OR category = 'post');
  UPDATE posts SET category = 'fragment' WHERE (media_url = '' OR media_url IS NULL) AND media_type = '' AND shared_post_id IS NULL AND (category IS NULL OR category = 'post');
`);

function seedDatabase() {
  const countRow = db.prepare('SELECT COUNT(*) as count FROM users').get();
  if (countRow.count > 0) return;

  const now = Date.now();
  const passHash = bcrypt.hashSync('password123', 10);

  const users = [
    {
      id: uuidv4(),
      name: 'Aarav Sharma',
      username: 'aarav',
      email: 'aarav@socialsphere.app',
      bio: 'Full-stack developer & travel enthusiast. Building cool things on the web!',
      location: 'Mumbai, India',
      avatar: 'https://api.dicebear.com/9.x/avataaars/svg?seed=Aarav',
      cover: 'https://images.unsplash.com/photo-1506744038136-46273834b3fb?w=1200&q=80'
    },
    {
      id: uuidv4(),
      name: 'Priya Patel',
      username: 'priya',
      email: 'priya@socialsphere.app',
      bio: 'UI/UX Designer | Coffee lover | Capturing everyday moments ✨',
      location: 'Bengaluru, India',
      avatar: 'https://api.dicebear.com/9.x/avataaars/svg?seed=Priya',
      cover: 'https://images.unsplash.com/photo-1519681393784-d120267933ba?w=1200&q=80'
    },
    {
      id: uuidv4(),
      name: 'Rohan Verma',
      username: 'rohan',
      email: 'rohan@socialsphere.app',
      bio: 'Photographer & music producer 🎧 Let’s connect!',
      location: 'Delhi, India',
      avatar: 'https://api.dicebear.com/9.x/avataaars/svg?seed=Rohan',
      cover: 'https://images.unsplash.com/photo-1470071459604-3b5ec3a7fe05?w=1200&q=80'
    }
  ];

  const insertUser = db.prepare(`
    INSERT INTO users (id, name, username, email, password_hash, avatar, cover, bio, location, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  for (const u of users) {
    insertUser.run(u.id, u.name, u.username, u.email, passHash, u.avatar, u.cover, u.bio, u.location, now - 86400000);
  }

  // Mutual follows among demo users
  const insertFollow = db.prepare('INSERT INTO follows (follower_id, following_id, created_at) VALUES (?, ?, ?)');
  insertFollow.run(users[0].id, users[1].id, now);
  insertFollow.run(users[1].id, users[0].id, now);
  insertFollow.run(users[0].id, users[2].id, now);
  insertFollow.run(users[2].id, users[1].id, now);

  // Sample posts
  const insertPost = db.prepare(`
    INSERT INTO posts (id, user_id, content, media_url, media_type, shared_post_id, shares_count, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, NULL, ?, ?, ?)
  `);

  const p1 = uuidv4();
  const p2 = uuidv4();
  const p3 = uuidv4();

  insertPost.run(
    p1,
    users[0].id,
    'Just launched SocialSphere! 🚀 Real-time chat, voice & video calls, stories, reactions, and more. Try creating a post or starting a call!',
    'https://images.unsplash.com/photo-1522071820081-009f0129c71c?w=1000&q=80',
    'image',
    2,
    now - 7200000,
    now - 7200000
  );

  insertPost.run(
    p2,
    users[1].id,
    'Golden hour views from the hills today. Sometimes you just need to unplug and enjoy nature. 🌄✨',
    'https://images.unsplash.com/photo-1469474968028-56623f02e42e?w=1000&q=80',
    'image',
    1,
    now - 3600000,
    now - 3600000
  );

  insertPost.run(
    p3,
    users[2].id,
    'Late night studio session cooking up some new lo-fi beats 🎧🔥 Who else is awake right now?',
    '',
    '',
    0,
    now - 1800000,
    now - 1800000
  );

  // Sample reactions
  const insertReaction = db.prepare('INSERT INTO post_reactions (post_id, user_id, type, created_at) VALUES (?, ?, ?, ?)');
  insertReaction.run(p1, users[1].id, 'love', now - 7000000);
  insertReaction.run(p1, users[2].id, 'like', now - 6900000);
  insertReaction.run(p2, users[0].id, 'wow', now - 3500000);

  // Sample comments and reply
  const c1 = uuidv4();
  const insertComment = db.prepare('INSERT INTO comments (id, post_id, user_id, parent_id, content, created_at) VALUES (?, ?, ?, ?, ?, ?)');
  insertComment.run(c1, p1, users[1].id, null, 'This looks super clean! Loving the real-time features 🔥', now - 6800000);
  insertComment.run(uuidv4(), p1, users[0].id, c1, 'Thanks Priya! Wait until you try the video calls 😄', now - 6700000);

  // Sample stories (valid for 24h)
  const insertStory = db.prepare(`
    INSERT INTO stories (id, user_id, media_url, media_type, text_content, bg_color, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const expires = now + 86400000;
  insertStory.run(uuidv4(), users[0].id, '', 'text', 'Welcome to SocialSphere! 👋 Tap to react or reply!', 'linear-gradient(135deg, #4f46e5, #06b6d4)', now - 1200000, expires);
  insertStory.run(uuidv4(), users[1].id, 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?w=800&q=80', 'image', 'Beach vibes 🌊', '', now - 900000, expires);
}

if (process.env.SEED_DEMO_DATA === 'true') {
  seedDatabase();
}

db.buildSearchChunks = buildSearchChunks;
db.indexUserSearchChunks = indexUserSearchChunks;
db.indexPostSearchChunks = indexPostSearchChunks;

module.exports = db;
