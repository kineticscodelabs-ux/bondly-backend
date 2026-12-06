const express = require('express');
const { v4: uuidv4 } = require('uuid');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { upload } = require('../middleware/upload');
const { hydratePost } = require('../utils/helpers');
const { uploadMediaFile } = require('../utils/cloudMedia');

const router = express.Router();

// 1. Trial Vibe -> Publish to Everyone
router.post('/posts/:id/publish-trial', authMiddleware, (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!post) return res.status(404).json({ error: 'Post not found' });
  if (post.user_id !== req.userId) return res.status(403).json({ error: 'Not authorized' });

  db.prepare('UPDATE posts SET is_trial = 0 WHERE id = ?').run(post.id);
  const updated = hydratePost(db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id), req.userId);
  req.app.get('io')?.emit('post:new', updated);
  res.json({ post: updated });
});

// 2. Post Poll Voting
router.post('/posts/:id/vote', authMiddleware, (req, res) => {
  const post = db.prepare('SELECT * FROM posts WHERE id = ?').get(req.params.id);
  if (!post || !post.poll_question) return res.status(404).json({ error: 'Poll not found' });

  const opts = JSON.parse(post.poll_options || '[]');
  const idx = Number(req.body.optionIndex);
  if (Number.isNaN(idx) || idx < 0 || idx >= opts.length) {
    return res.status(400).json({ error: 'Invalid option' });
  }
  const votes = JSON.parse(post.poll_votes || '{}');
  votes[req.userId] = idx;
  db.prepare('UPDATE posts SET poll_votes = ? WHERE id = ?').run(JSON.stringify(votes), post.id);
  res.json({ post: hydratePost(db.prepare('SELECT * FROM posts WHERE id = ?').get(post.id), req.userId) });
});

// 3. Story Poll Sticker Voting
router.post('/stories/:id/vote', authMiddleware, (req, res) => {
  const story = db.prepare('SELECT * FROM stories WHERE id = ?').get(req.params.id);
  if (!story || !story.sticker_poll_q) return res.status(404).json({ error: 'Story poll not found' });

  const opts = JSON.parse(story.sticker_poll_opts || '[]');
  const idx = Number(req.body.optionIndex);
  if (Number.isNaN(idx) || idx < 0 || idx >= opts.length) {
    return res.status(400).json({ error: 'Invalid option' });
  }
  const votes = JSON.parse(story.sticker_poll_votes || '{}');
  votes[req.userId] = idx;
  db.prepare('UPDATE stories SET sticker_poll_votes = ? WHERE id = ?').run(JSON.stringify(votes), story.id);
  res.json({ ok: true, votes });
});

// 4. Notes (Inbox Notes & Post/Vibe Notes)
router.get('/notes', authMiddleware, (req, res) => {
  const now = Date.now();
  const rows = db.prepare(`
    SELECT n.*, u.name AS author_name, u.username AS author_username, u.avatar AS author_avatar
    FROM notes n
    JOIN users u ON u.id = n.user_id
    WHERE n.expires_at > ?
    ORDER BY n.created_at DESC
  `).all(now);
  res.json({ notes: rows });
});

router.post('/notes', authMiddleware, (req, res) => {
  const content = (req.body.content || '').trim();
  const musicTag = (req.body.musicTag || '').trim();
  const postId = req.body.postId || null;
  if (!content) return res.status(400).json({ error: 'Note cannot be empty' });

  const id = uuidv4();
  const now = Date.now();
  const expiresAt = now + 24 * 60 * 60 * 1000;
  db.prepare(`
    INSERT INTO notes (id, user_id, post_id, content, music_tag, created_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(id, req.userId, postId, content.slice(0, 100), musicTag, now, expiresAt);

  const note = db.prepare(`
    SELECT n.*, u.name AS author_name, u.username AS author_username, u.avatar AS author_avatar
    FROM notes n JOIN users u ON u.id = n.user_id WHERE n.id = ?
  `).get(id);
  res.status(201).json({ note });
});

// 5. Bondly Blend (Shared Vibe Feed between 2 friends)
router.get('/blend/:peerId', authMiddleware, (req, res) => {
  const rawVibes = db.prepare(`
    SELECT * FROM posts
    WHERE category = 'vibe' AND (is_trial = 0 OR user_id = ?)
    ORDER BY created_at DESC
    LIMIT 30
  `).all(req.userId);
  const vibes = rawVibes.map((p) => hydratePost(p, req.userId));
  res.json({ vibes });
});

// 6. Chat Lock with Secret Code
router.post('/chat-lock', authMiddleware, (req, res) => {
  const { peerId, secretCode } = req.body;
  if (!peerId || !secretCode || String(secretCode).trim().length < 3) {
    return res.status(400).json({ error: 'Peer ID and secret code (3+ chars) required' });
  }
  db.prepare(`
    INSERT INTO chat_locks (user_id, peer_id, secret_code, created_at)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id, peer_id) DO UPDATE SET secret_code = EXCLUDED.secret_code
  `).run(req.userId, peerId, String(secretCode).trim(), Date.now());
  res.json({ ok: true });
});

router.post('/chat-lock/unlock', authMiddleware, (req, res) => {
  const secretCode = String(req.body.secretCode || '').trim();
  const rows = db.prepare('SELECT peer_id FROM chat_locks WHERE user_id = ? AND secret_code = ?').all(
    req.userId, secretCode
  );
  res.json({ unlockedPeerIds: rows.map((r) => r.peer_id) });
});

// 7. View Once Message Consumption
router.post('/messages/:id/view-once', authMiddleware, (req, res) => {
  const msg = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id);
  if (!msg) return res.status(404).json({ error: 'Message not found' });
  if (msg.receiver_id !== req.userId && msg.sender_id !== req.userId) {
    return res.status(403).json({ error: 'Not authorized' });
  }
  if (msg.receiver_id === req.userId && msg.view_once) {
    db.prepare(`
      UPDATE messages SET viewed_at = ?, content = 'Opened (View Once)', media_url = '', media_type = ''
      WHERE id = ?
    `).run(Date.now(), msg.id);
  }
  res.json({ ok: true });
});

// 8. Broadcast Channels
router.get('/channels', authMiddleware, (req, res) => {
  const channels = db.prepare(`
    SELECT c.*, u.name AS creator_name, u.avatar AS creator_avatar,
      (SELECT COUNT(*) FROM channel_posts cp WHERE cp.channel_id = c.id) AS postCount
    FROM channels c
    JOIN users u ON u.id = c.creator_id
    ORDER BY c.created_at DESC
  `).all();
  res.json({ channels });
});

router.post('/channels', authMiddleware, (req, res) => {
  const name = (req.body.name || '').trim();
  const description = (req.body.description || '').trim();
  if (!name) return res.status(400).json({ error: 'Channel name required' });

  const id = uuidv4();
  db.prepare('INSERT INTO channels (id, name, description, creator_id, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id, name, description, req.userId, Date.now()
  );
  const channel = db.prepare(`
    SELECT c.*, u.name AS creator_name, u.avatar AS creator_avatar, 0 AS postCount
    FROM channels c JOIN users u ON u.id = c.creator_id WHERE c.id = ?
  `).get(id);
  res.status(201).json({ channel });
});

router.get('/channels/:id/posts', authMiddleware, (req, res) => {
  const posts = db.prepare(`
    SELECT cp.*, u.name AS author_name, u.avatar AS author_avatar
    FROM channel_posts cp JOIN users u ON u.id = cp.author_id
    WHERE cp.channel_id = ?
    ORDER BY cp.created_at DESC
  `).all(req.params.id);
  res.json({ posts });
});

router.post('/channels/:id/posts', authMiddleware, (req, res) => {
  const channel = db.prepare('SELECT * FROM channels WHERE id = ?').get(req.params.id);
  if (!channel) return res.status(404).json({ error: 'Channel not found' });
  if (channel.creator_id !== req.userId) return res.status(403).json({ error: 'Only channel owner can broadcast' });

  const content = (req.body.content || '').trim();
  const questionPrompt = (req.body.questionPrompt || '').trim();
  if (!content) return res.status(400).json({ error: 'Broadcast content required' });

  const id = uuidv4();
  db.prepare('INSERT INTO channel_posts (id, channel_id, author_id, content, question_prompt, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
    id, channel.id, req.userId, content, questionPrompt, Date.now()
  );
  const post = db.prepare(`
    SELECT cp.*, u.name AS author_name, u.avatar AS author_avatar
    FROM channel_posts cp JOIN users u ON u.id = cp.author_id WHERE cp.id = ?
  `).get(id);
  res.status(201).json({ post });
});

// 9. Local Events & Marketplace
router.get('/local', authMiddleware, (req, res) => {
  const events = db.prepare(`
    SELECT e.*, u.name AS creator_name, u.avatar AS creator_avatar
    FROM events e JOIN users u ON u.id = e.creator_id
    ORDER BY e.created_at DESC
  `).all().map((e) => ({ ...e, attendees: JSON.parse(e.attendees || '[]') }));

  const items = db.prepare(`
    SELECT m.*, u.name AS seller_name, u.avatar AS seller_avatar
    FROM marketplace_items m JOIN users u ON u.id = m.seller_id
    ORDER BY m.created_at DESC
  `).all().map((i) => ({ ...i, votes: JSON.parse(i.votes || '[]') }));

  res.json({ events, items });
});

router.post('/events', authMiddleware, (req, res) => {
  const title = (req.body.title || '').trim();
  const city = (req.body.city || '').trim();
  const eventDate = (req.body.eventDate || '').trim();
  const description = (req.body.description || '').trim();
  if (!title || !eventDate) return res.status(400).json({ error: 'Event title and date required' });

  const id = uuidv4();
  db.prepare('INSERT INTO events (id, creator_id, title, city, event_date, description, attendees, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
    id, req.userId, title, city, eventDate, description, JSON.stringify([req.userId]), Date.now()
  );
  const event = db.prepare(`
    SELECT e.*, u.name AS creator_name, u.avatar AS creator_avatar
    FROM events e JOIN users u ON u.id = e.creator_id WHERE e.id = ?
  `).get(id);
  res.status(201).json({ event: { ...event, attendees: JSON.parse(event.attendees || '[]') } });
});

router.post('/events/:id/rsvp', authMiddleware, (req, res) => {
  const ev = db.prepare('SELECT * FROM events WHERE id = ?').get(req.params.id);
  if (!ev) return res.status(404).json({ error: 'Event not found' });
  const attendees = JSON.parse(ev.attendees || '[]');
  const idx = attendees.indexOf(req.userId);
  if (idx >= 0) attendees.splice(idx, 1);
  else attendees.push(req.userId);
  db.prepare('UPDATE events SET attendees = ? WHERE id = ?').run(JSON.stringify(attendees), ev.id);
  res.json({ attendees });
});

router.post('/marketplace', authMiddleware, upload.single('image'), async (req, res) => {
  try {
    const title = (req.body.title || '').trim();
    const price = (req.body.price || '').trim();
    const city = (req.body.city || '').trim();
    const description = (req.body.description || '').trim();
    if (!title || !price) return res.status(400).json({ error: 'Title and price required' });

    let imageUrl = '';
    if (req.file) {
      imageUrl = (await uploadMediaFile(req.file)).url;
    }

    const id = uuidv4();
    db.prepare('INSERT INTO marketplace_items (id, seller_id, title, price, city, image_url, description, votes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, \'[]\', ?)').run(
      id, req.userId, title, price, city, imageUrl, description, Date.now()
    );
    const item = db.prepare(`
      SELECT m.*, u.name AS seller_name, u.avatar AS seller_avatar
      FROM marketplace_items m JOIN users u ON u.id = m.seller_id WHERE m.id = ?
    `).get(id);
    res.status(201).json({ item: { ...item, votes: [] } });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

router.post('/marketplace/:id/vote', authMiddleware, (req, res) => {
  const item = db.prepare('SELECT * FROM marketplace_items WHERE id = ?').get(req.params.id);
  if (!item) return res.status(404).json({ error: 'Listing not found' });
  const votes = JSON.parse(item.votes || '[]');
  const idx = votes.indexOf(req.userId);
  if (idx >= 0) votes.splice(idx, 1);
  else votes.push(req.userId);
  db.prepare('UPDATE marketplace_items SET votes = ? WHERE id = ?').run(JSON.stringify(votes), item.id);
  res.json({ votes });
});

// 10. Memories ("On This Day" / Throwbacks) & Algorithm Reset
router.get('/memories', authMiddleware, (req, res) => {
  const rows = db.prepare(`
    SELECT * FROM posts WHERE user_id = ? ORDER BY created_at ASC LIMIT 20
  `).all(req.userId);
  res.json({ memories: rows.map((p) => hydratePost(p, req.userId)) });
});

router.post('/algorithm/reset', authMiddleware, (req, res) => {
  const defaults = JSON.stringify({ closeFriends: 50, following: 30, explore: 20 });
  db.prepare('UPDATE user_settings SET feed_weights = ?, updated_at = ? WHERE user_id = ?').run(
    defaults, Date.now(), req.userId
  );
  res.json({ ok: true, feed_weights: JSON.parse(defaults) });
});

// 11. GIF Search (Giphy API if configured, else curated animated reaction GIFs)
const CURATED_GIFS = [
  { id: 'g1', title: 'Happy Dance', tags: 'happy dance party celebrate', url: 'https://media.giphy.com/media/l0MYt5jPR6QX5pnqM/giphy.gif' },
  { id: 'g2', title: 'Heart Love', tags: 'love heart cute', url: 'https://media.giphy.com/media/26BRv0ThflsHCqDrG/giphy.gif' },
  { id: 'g3', title: 'Fire Lit', tags: 'fire lit awesome cool', url: 'https://media.giphy.com/media/3o7abB06u9bNzA8lu8/giphy.gif' },
  { id: 'g4', title: 'Laughing LOL', tags: 'laugh haha lol funny', url: 'https://media.giphy.com/media/ZqlvCTNHpqrio/giphy.gif' },
  { id: 'g5', title: 'Mind Blown Wow', tags: 'wow mind blown shocked', url: 'https://media.giphy.com/media/xT0xeJpnrWC4XWblEk/giphy.gif' },
  { id: 'g6', title: 'Clapping Applause', tags: 'clap bravo congrats', url: 'https://media.giphy.com/media/l3q2XhfQ8oCkm1Ts4/giphy.gif' },
  { id: 'g7', title: 'Thumbs Up Cool', tags: 'thumbs up ok yes cool', url: 'https://media.giphy.com/media/111ebonMs90YLu/giphy.gif' },
  { id: 'g8', title: 'Sad Cry', tags: 'sad cry sorry', url: 'https://media.giphy.com/media/d2lcHJTG5Tscg/giphy.gif' }
];

const gifCache = new Map(); // Map<query, { gifs: [], cachedAt: number }>
const GIF_CACHE_TTL_MS = 10 * 60 * 1000;

router.get('/gifs', authMiddleware, async (req, res) => {
  const q = (req.query.q || '').trim().toLowerCase();
  const cacheEntry = gifCache.get(q);
  if (cacheEntry && Date.now() - cacheEntry.cachedAt < GIF_CACHE_TTL_MS) {
    return res.json({ gifs: cacheEntry.gifs, cached: true });
  }

  const giphyKey = process.env.GIPHY_API_KEY;
  if (giphyKey) {
    try {
      const endpoint = q
        ? `https://api.giphy.com/v1/gifs/search?api_key=${giphyKey}&q=${encodeURIComponent(q)}&limit=15&rating=pg-13`
        : `https://api.giphy.com/v1/gifs/trending?api_key=${giphyKey}&limit=15&rating=pg-13`;
      const r = await fetch(endpoint);
      const data = await r.json();
      if (Array.isArray(data.data) && data.data.length > 0) {
        const trimmed = data.data
          .map((g) => ({
            id: g.id,
            title: (g.title || 'GIF').slice(0, 40),
            url: g.images?.fixed_height?.url || g.images?.original?.url
          }))
          .filter((g) => g.url);
        if (trimmed.length > 0) {
          gifCache.set(q, { gifs: trimmed, cachedAt: Date.now() });
          if (gifCache.size > 150) {
            const oldestKey = gifCache.keys().next().value;
            gifCache.delete(oldestKey);
          }
          return res.json({ gifs: trimmed, cached: false });
        }
      }
    } catch {}
  }

  // Fallback to public Tenor/Giphy-compatible curated list if GIPHY_API_KEY is missing or empty
  const filtered = q
    ? CURATED_GIFS.filter((g) => g.title.toLowerCase().includes(q) || g.tags.includes(q))
    : CURATED_GIFS;
  res.json({ gifs: filtered.length ? filtered : CURATED_GIFS });
});

// 12. Story Emoji Slider Rating
router.post('/stories/:id/slider', authMiddleware, (req, res) => {
  const value = Math.max(0, Math.min(100, Number(req.body.value) || 0));
  const story = db.prepare('SELECT id, user_id FROM stories WHERE id = ?').get(req.params.id);
  if (!story) return res.status(404).json({ error: 'Story not found' });

  db.prepare('INSERT INTO story_reactions (id, story_id, user_id, type, created_at) VALUES (?, ?, ?, ?, ?)').run(
    uuidv4(), story.id, req.userId, `slider:${value}%`, Date.now()
  );
  res.json({ ok: true, value });
});

module.exports = router;
