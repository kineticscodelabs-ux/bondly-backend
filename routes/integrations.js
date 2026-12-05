const express = require('express');
const crypto = require('node:crypto');
const fs = require('node:fs');
const { Pool } = require('pg');
const { MongoClient } = require('mongodb');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { upload } = require('../middleware/upload');

const router = express.Router();

let pgPool = null;
function getPgPool() {
  const url = process.env.FREE_SQL_URL || process.env.DATABASE_URL;
  if (!url) return null;
  if (!pgPool) {
    pgPool = new Pool({
      connectionString: url,
      ssl: url.includes('localhost') || url.includes('127.0.0.1') ? false : { rejectUnauthorized: false }
    });
  }
  return pgPool;
}

let mongoClient = null;
async function getMongoDb() {
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  if (!mongoClient) {
    mongoClient = new MongoClient(uri);
    await mongoClient.connect();
  }
  return mongoClient.db(process.env.MONGODB_DB || 'bondly');
}

// Overview status of all free-tier integrations
router.get('/status', authMiddleware, (req, res) => {
  res.json({
    relationalFreeSql: {
      configured: !!(process.env.FREE_SQL_URL || process.env.DATABASE_URL),
      envVars: ['FREE_SQL_URL or DATABASE_URL']
    },
    mongodb: {
      configured: !!process.env.MONGODB_URI,
      envVars: ['MONGODB_URI', 'MONGODB_DB (optional)']
    },
    cloudinary: {
      configured: !!(
        process.env.CLOUDINARY_CLOUD_NAME &&
        process.env.CLOUDINARY_API_KEY &&
        process.env.CLOUDINARY_API_SECRET
      ),
      envVars: ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']
    },
    supabaseStorage: {
      configured: !!(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_KEY),
      envVars: ['SUPABASE_URL', 'SUPABASE_SERVICE_KEY', 'SUPABASE_BUCKET (optional)']
    }
  });
});

// ---------------- 1. RELATIONAL FREE SQL (PostgreSQL / Neon / Supabase / Render) ----------------
router.get('/sql/status', authMiddleware, async (req, res) => {
  const pool = getPgPool();
  if (!pool) {
    return res.json({ configured: false, connected: false, message: 'Set FREE_SQL_URL or DATABASE_URL' });
  }
  try {
    const r = await pool.query('SELECT NOW() as now');
    res.json({ configured: true, connected: true, serverTime: r.rows[0].now });
  } catch (err) {
    res.status(500).json({ configured: true, connected: false, error: err.message });
  }
});

router.post('/sql/sync', authMiddleware, async (req, res) => {
  const pool = getPgPool();
  if (!pool) {
    return res.status(400).json({ error: 'FREE_SQL_URL or DATABASE_URL is not configured' });
  }
  try {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS bondly_users (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        username TEXT UNIQUE NOT NULL,
        email TEXT NOT NULL,
        avatar TEXT,
        bio TEXT,
        created_at BIGINT
      );
      CREATE TABLE IF NOT EXISTS bondly_posts (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        content TEXT,
        media_url TEXT,
        media_type TEXT,
        category TEXT DEFAULT 'post',
        shares_count INT DEFAULT 0,
        created_at BIGINT
      );
    `);

    const users = db.prepare('SELECT id, name, username, email, avatar, bio, created_at FROM users').all();
    for (const u of users) {
      await pool.query(
        `INSERT INTO bondly_users (id, name, username, email, avatar, bio, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name, bio = EXCLUDED.bio, avatar = EXCLUDED.avatar`,
        [u.id, u.name, u.username, u.email, u.avatar, u.bio, u.created_at]
      );
    }

    const posts = db.prepare('SELECT id, user_id, content, media_url, media_type, category, shares_count, created_at FROM posts').all();
    for (const p of posts) {
      await pool.query(
        `INSERT INTO bondly_posts (id, user_id, content, media_url, media_type, category, shares_count, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (id) DO UPDATE SET content = EXCLUDED.content, shares_count = EXCLUDED.shares_count`,
        [p.id, p.user_id, p.content, p.media_url, p.media_type, p.category || 'post', p.shares_count, p.created_at]
      );
    }

    res.json({ ok: true, syncedUsers: users.length, syncedPosts: posts.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/sql/posts', authMiddleware, async (req, res) => {
  const pool = getPgPool();
  if (!pool) {
    return res.status(400).json({ error: 'FREE_SQL_URL or DATABASE_URL is not configured' });
  }
  try {
    const r = await pool.query('SELECT * FROM bondly_posts ORDER BY created_at DESC LIMIT 50');
    res.json({ posts: r.rows });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------- 2. MONGODB ATLAS (FREE TIER) ----------------
router.get('/mongo/status', authMiddleware, async (req, res) => {
  if (!process.env.MONGODB_URI) {
    return res.json({ configured: false, connected: false, message: 'Set MONGODB_URI' });
  }
  try {
    const mdb = await getMongoDb();
    await mdb.command({ ping: 1 });
    res.json({ configured: true, connected: true, dbName: mdb.databaseName });
  } catch (err) {
    res.status(500).json({ configured: true, connected: false, error: err.message });
  }
});

router.post('/mongo/sync', authMiddleware, async (req, res) => {
  try {
    const mdb = await getMongoDb();
    if (!mdb) {
      return res.status(400).json({ error: 'MONGODB_URI is not configured' });
    }

    const users = db.prepare('SELECT id, name, username, email, avatar, bio, created_at FROM users').all();
    const posts = db.prepare('SELECT id, user_id, content, media_url, media_type, category, shares_count, created_at FROM posts').all();

    if (users.length > 0) {
      await mdb.collection('users').bulkWrite(
        users.map((u) => ({
          updateOne: { filter: { id: u.id }, update: { $set: u }, upsert: true }
        }))
      );
    }
    if (posts.length > 0) {
      await mdb.collection('posts').bulkWrite(
        posts.map((p) => ({
          updateOne: { filter: { id: p.id }, update: { $set: p }, upsert: true }
        }))
      );
    }

    res.json({ ok: true, syncedUsers: users.length, syncedPosts: posts.length });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.get('/mongo/posts', authMiddleware, async (req, res) => {
  try {
    const mdb = await getMongoDb();
    if (!mdb) {
      return res.status(400).json({ error: 'MONGODB_URI is not configured' });
    }
    const posts = await mdb.collection('posts').find({}).sort({ created_at: -1 }).limit(50).toArray();
    res.json({ posts });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------- 3. CLOUDINARY (FREE TIER MEDIA) ----------------
router.get('/media/cloudinary/signature', authMiddleware, (req, res) => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) {
    return res.status(400).json({ error: 'Cloudinary env vars not configured' });
  }

  const timestamp = Math.floor(Date.now() / 1000);
  const folder = 'bondly';
  const signature = crypto
    .createHash('sha1')
    .update(`folder=${folder}&timestamp=${timestamp}${apiSecret}`)
    .digest('hex');

  res.json({ cloudName, apiKey, timestamp, folder, signature });
});

router.post('/media/cloudinary/upload', authMiddleware, upload.single('file'), async (req, res) => {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) {
    return res.status(400).json({ error: 'Cloudinary env vars (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) not configured' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  try {
    const timestamp = Math.floor(Date.now() / 1000);
    const folder = 'bondly';
    const signature = crypto
      .createHash('sha1')
      .update(`folder=${folder}&timestamp=${timestamp}${apiSecret}`)
      .digest('hex');

    const buffer = fs.readFileSync(req.file.path);
    const blob = new Blob([buffer], { type: req.file.mimetype });
    const form = new FormData();
    form.append('file', blob, req.file.originalname);
    form.append('api_key', apiKey);
    form.append('timestamp', String(timestamp));
    form.append('folder', folder);
    form.append('signature', signature);

    const resourceType = req.file.mimetype.startsWith('video/') ? 'video' : 'image';
    const r = await fetch(`https://api.cloudinary.com/v1_1/${cloudName}/${resourceType}/upload`, {
      method: 'POST',
      body: form
    });
    const data = await r.json();
    if (!r.ok) {
      return res.status(502).json({ error: data.error?.message || 'Cloudinary upload failed' });
    }
    res.json({ url: data.secure_url, publicId: data.public_id, provider: 'cloudinary' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// ---------------- 4. SUPABASE STORAGE (FREE TIER MEDIA) ----------------
router.post('/media/supabase/upload', authMiddleware, upload.single('file'), async (req, res) => {
  const supabaseUrl = process.env.SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_KEY;
  const bucket = process.env.SUPABASE_BUCKET || 'bondly-media';

  if (!supabaseUrl || !serviceKey) {
    return res.status(400).json({ error: 'Supabase env vars (SUPABASE_URL, SUPABASE_SERVICE_KEY) not configured' });
  }
  if (!req.file) {
    return res.status(400).json({ error: 'No file uploaded' });
  }

  try {
    const fileBuffer = fs.readFileSync(req.file.path);
    const objectPath = `uploads/${req.file.filename}`;
    const cleanBase = supabaseUrl.replace(/\/+$/, '');

    const r = await fetch(`${cleanBase}/storage/v1/object/${bucket}/${objectPath}`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${serviceKey}`,
        apikey: serviceKey,
        'Content-Type': req.file.mimetype,
        'x-upsert': 'true'
      },
      body: fileBuffer
    });

    if (!r.ok) {
      const errData = await r.json().catch(() => ({}));
      return res.status(502).json({ error: errData.message || 'Supabase Storage upload failed' });
    }

    const publicUrl = `${cleanBase}/storage/v1/object/public/${bucket}/${objectPath}`;
    res.json({ url: publicUrl, path: objectPath, provider: 'supabase' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
