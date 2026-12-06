const express = require('express');
const db = require('../db');
const { authMiddleware } = require('../middleware/auth');
const {
  ALL_MOODS,
  getOrCreateUserMlProfile,
  ingestTelemetryBatch,
  formatProfileSummary
} = require('../utils/mlEngine');

const router = express.Router();

router.get('/profile', authMiddleware, (req, res) => {
  const profile = getOrCreateUserMlProfile(req.userId);
  res.json({ profile: formatProfileSummary(profile) });
});

router.post('/telemetry', authMiddleware, (req, res) => {
  const events = Array.isArray(req.body.events) ? req.body.events : [];
  const io = req.app.get('io');
  const updated = ingestTelemetryBatch(req.userId, events, io);
  res.json({ profile: formatProfileSummary(updated), processed: events.length });
});

router.put('/preferences', authMiddleware, (req, res) => {
  const profile = getOrCreateUserMlProfile(req.userId);
  const activeMood = req.body.activeMood;
  const dopamineMode = req.body.dopamineMode;
  const personalizationEnabled = req.body.personalizationEnabled;

  const nextMood = activeMood === 'auto' || ALL_MOODS.includes(activeMood)
    ? activeMood
    : profile.activeMood;
  const nextDopamine = ['balanced', 'high_energy', 'calm_focus'].includes(dopamineMode)
    ? dopamineMode
    : profile.dopamineMode;
  const nextEnabled = personalizationEnabled !== undefined
    ? (personalizationEnabled ? 1 : 0)
    : (profile.personalizationEnabled ? 1 : 0);

  db.prepare(`
    UPDATE user_ml_profiles
    SET active_mood = ?, dopamine_mode = ?, personalization_enabled = ?, updated_at = ?
    WHERE user_id = ?
  `).run(nextMood, nextDopamine, nextEnabled, Date.now(), req.userId);

  const updated = getOrCreateUserMlProfile(req.userId);
  const summary = formatProfileSummary(updated);
  req.app.get('io')?.to(`user:${req.userId}`).emit('ml:profile_updated', summary);
  res.json({ profile: summary });
});

router.post('/feedback', authMiddleware, (req, res) => {
  const { postId, action, topic } = req.body;
  const eventType = action === 'more' ? 'save' : 'not_interested';
  const io = req.app.get('io');
  const updated = ingestTelemetryBatch(
    req.userId,
    [
      {
        event_type: eventType,
        entity_type: postId ? 'post' : 'topic',
        entity_id: postId || '',
        metadata: topic ? { topics: [topic] } : {}
      }
    ],
    io
  );
  res.json({ profile: formatProfileSummary(updated) });
});

router.post('/reset', authMiddleware, (req, res) => {
  const now = Date.now();
  db.prepare(`
    UPDATE user_ml_profiles
    SET topic_weights_json = '{}',
        creator_weights_json = '{}',
        mood_scores_json = '{"chill":1,"hyped":1,"funny":1,"deep":1,"focus":1,"inspire":1}',
        suppressed_topics_json = '{}',
        active_mood = 'auto',
        avg_dwell_ms = 0,
        avg_scroll_velocity = 0,
        skip_rate = 0,
        total_signals = 0,
        last_learned_at = ?,
        updated_at = ?
    WHERE user_id = ?
  `).run(now, now, req.userId);

  const updated = getOrCreateUserMlProfile(req.userId);
  const summary = formatProfileSummary(updated);
  req.app.get('io')?.to(`user:${req.userId}`).emit('ml:profile_updated', summary);
  res.json({ profile: summary });
});

module.exports = router;
