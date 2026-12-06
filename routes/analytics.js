const express = require('express');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const { getCreatorDataAnalysis } = require('../utils/mlEngine');

const router = express.Router();

router.get('/creator', authMiddleware, (req, res) => {
  const userId = req.userId;
  const posts = db.prepare('SELECT * FROM posts WHERE user_id = ? ORDER BY created_at DESC').all(userId);
  const followersCount = db.prepare('SELECT COUNT(*) AS c FROM follows WHERE following_id = ?').get(userId).c;
  const followingCount = db.prepare('SELECT COUNT(*) AS c FROM follows WHERE follower_id = ?').get(userId).c;

  let totalReactions = 0;
  let totalComments = 0;
  let totalShares = 0;

  const postPerformance = posts.map((p) => {
    const reactions = db.prepare('SELECT COUNT(*) AS c FROM post_reactions WHERE post_id = ?').get(p.id).c;
    const comments = db.prepare('SELECT COUNT(*) AS c FROM comments WHERE post_id = ?').get(p.id).c;
    const shares = p.shares_count || 0;
    totalReactions += reactions;
    totalComments += comments;
    totalShares += shares;
    return {
      id: p.id,
      category: p.category || 'post',
      content: (p.content || 'Media post').slice(0, 60),
      reactions,
      comments,
      shares,
      engagement: reactions + comments + shares,
      created_at: p.created_at
    };
  });

  postPerformance.sort((a, b) => b.engagement - a.engagement);

  const byCategory = {
    posts: posts.filter((p) => (p.category || 'post') === 'post').length,
    fragments: posts.filter((p) => p.category === 'fragment').length,
    vibes: posts.filter((p) => p.category === 'vibe').length
  };

  res.json({
    summary: {
      totalPosts: posts.length,
      byCategory,
      followersCount,
      followingCount,
      totalReactions,
      totalComments,
      totalShares,
      totalEngagement: totalReactions + totalComments + totalShares
    },
    topPosts: postPerformance.slice(0, 5),
    dataAnalysis: getCreatorDataAnalysis(userId)
  });
});

router.get('/ice-servers', authMiddleware, async (req, res) => {
  const iceServers = [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' }
  ];

  if (process.env.TURN_URL && process.env.TURN_USERNAME && process.env.TURN_CREDENTIAL) {
    iceServers.push({
      urls: process.env.TURN_URL,
      username: process.env.TURN_USERNAME,
      credential: process.env.TURN_CREDENTIAL
    });
  } else if (process.env.METERED_APP_NAME && process.env.METERED_API_KEY) {
    try {
      const resp = await fetch(
        `https://${encodeURIComponent(process.env.METERED_APP_NAME)}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(process.env.METERED_API_KEY)}`,
        { signal: AbortSignal.timeout(3500) }
      );
      if (resp.ok) {
        const list = await resp.json();
        if (Array.isArray(list)) iceServers.push(...list);
      }
    } catch {}
  } else {
    // Public OpenRelay TURN fallback for mobile 4G/5G symmetric NAT traversal
    iceServers.push(
      {
        urls: 'turn:openrelay.metered.ca:80',
        username: 'openrelayproject',
        credential: 'openrelayproject'
      },
      {
        urls: 'turn:openrelay.metered.ca:443',
        username: 'openrelayproject',
        credential: 'openrelayproject'
      },
      {
        urls: 'turns:openrelay.metered.ca:443?transport=tcp',
        username: 'openrelayproject',
        credential: 'openrelayproject'
      }
    );
  }

  res.json({ iceServers });
});

module.exports = router;
