const { v4: uuidv4 } = require('uuid');
const db = require('../db');

const TOPIC_LEXICON = {
  music: ['music', 'lo-fi', 'lofi', 'beats', 'song', 'sing', 'guitar', 'playlist', 'studio', 'concert', 'ghazal', 'rap', 'track', '🎧', '🎵', '🎶'],
  tech: ['tech', 'code', 'coding', 'dev', 'developer', 'ai', 'ml', 'app', 'startup', 'react', 'node', 'python', 'javascript', 'software', 'build', 'launch', '💻', '🚀'],
  fitness: ['gym', 'workout', 'run', 'running', 'yoga', 'fitness', 'health', 'protein', 'cardio', 'morning walk', 'strength', '💪', '🏃'],
  comedy: ['lol', 'lmao', 'funny', 'meme', 'joke', 'haha', 'comedy', 'roast', 'sarcasm', 'hilarious', '😂', '🤣', '💀'],
  travel: ['travel', 'trip', 'hills', 'beach', 'mountain', 'flight', 'roadtrip', 'nature', 'sunset', 'sunrise', 'explore', '🌄', '🌊', '✈️'],
  food: ['coffee', 'chai', 'food', 'dinner', 'lunch', 'biryani', 'pizza', 'recipe', 'cafe', 'cooking', 'hungry', '☕', '🍕', '🍜'],
  poetry: ['shayari', 'poetry', 'poem', 'thoughts', 'midnight', 'heart', 'feelings', 'silence', 'quote', 'words', '💭', '🌙', '✨'],
  gaming: ['game', 'gaming', 'bgmi', 'valorant', 'ps5', 'xbox', 'stream', 'esports', 'clutch', 'rank', '🎮'],
  art: ['design', 'ui', 'ux', 'art', 'sketch', 'photo', 'photography', 'camera', 'aesthetic', 'creative', '🎨', '📸'],
  finance: ['money', 'stock', 'crypto', 'invest', 'startup', 'business', 'career', 'hustle', 'income', '📈', '💼'],
  relationships: ['friend', 'friends', 'bestie', 'love', 'family', 'bond', 'call', 'hangout', 'vibe', 'together', '❤️', '🫂']
};

const MOOD_LEXICON = {
  hyped: ['fire', 'lit', 'launch', 'rocket', 'excited', 'win', 'party', 'hype', 'lets go', 'energy', 'insane', 'crazy', '🔥', '🚀', '⚡', '🎉'],
  chill: ['chill', 'lofi', 'lo-fi', 'coffee', 'chai', 'sunset', 'beach', 'nature', 'unplug', 'relax', 'calm', 'peace', 'breeze', '☕', '🌊', '🌄', '🎧'],
  funny: ['lol', 'lmao', 'haha', 'meme', 'funny', 'joke', 'bruh', 'bro', 'roast', 'comedy', '😂', '🤣', '😜', '💀'],
  deep: ['midnight', 'thoughts', 'silence', 'life', 'meaning', 'feel', 'alone', 'honest', 'truth', 'reflect', 'shayari', '💭', '🌙', '🖤'],
  focus: ['build', 'coding', 'study', 'work', 'focus', 'deep work', 'learn', 'goals', 'productivity', 'grind', '💻', '📚', '🎯'],
  inspire: ['grateful', 'proud', 'dream', 'journey', 'growth', 'create', 'kindness', 'real', 'hope', 'smile', '✨', '🌟', '🙌']
};

const AROUSAL_WORDS = ['breaking', 'shocking', 'insane', 'crazy', 'unpopular', 'debate', 'hot take', 'crazy', 'wtf', 'omg', 'secret', 'exposed', 'viral', '🔥', '🚨', '😱', '🤯', '💥'];
const ALL_MOODS = ['chill', 'hyped', 'funny', 'deep', 'focus', 'inspire'];

// Stage 4: In-memory Real-Time Session Vector (expires after 30 mins idle)
// Map<userId, { topicWeights: {}, moodCounts: {}, recentActions: [], lastActive: number }>
const sessionVectors = new Map();

function getSessionVector(userId) {
  const now = Date.now();
  let sv = sessionVectors.get(userId);
  if (!sv || now - sv.lastActive > 30 * 60 * 1000) {
    sv = { topicWeights: {}, moodCounts: {}, recentActions: [], lastActive: now };
    sessionVectors.set(userId, sv);
  }
  return sv;
}

function safeParseJson(str, fallback) {
  if (!str) return fallback;
  try {
    const parsed = JSON.parse(str);
    return parsed && typeof parsed === 'object' ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function classifyContent(text = '', category = 'post') {
  const raw = String(text || '');
  const lower = raw.toLowerCase();
  const topicScores = {};

  for (const [topic, keywords] of Object.entries(TOPIC_LEXICON)) {
    let hits = 0;
    for (const kw of keywords) {
      if (lower.includes(kw)) hits += 1;
    }
    if (hits > 0) topicScores[topic] = hits;
  }

  const topics = Object.entries(topicScores)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([t]) => t);
  if (topics.length === 0) topics.push('general');

  const moodHits = { chill: 0, hyped: 0, funny: 0, deep: 0, focus: 0, inspire: 0 };
  for (const [mood, keywords] of Object.entries(MOOD_LEXICON)) {
    for (const kw of keywords) {
      if (lower.includes(kw)) moodHits[mood] += 1;
    }
  }

  if (category === 'vibe') moodHits.hyped += 0.6;
  if (category === 'fragment') moodHits.deep += 0.5;
  const exclCount = (lower.match(/!/g) || []).length;
  if (exclCount >= 2) moodHits.hyped += 0.8;
  if (lower.includes('?')) moodHits.deep += 0.3;

  let bestMood = category === 'vibe' ? 'hyped' : category === 'fragment' ? 'deep' : 'chill';
  let bestMoodVal = 0;
  for (const [m, val] of Object.entries(moodHits)) {
    if (val > bestMoodVal) {
      bestMoodVal = val;
      bestMood = m;
    }
  }

  let energyScore = 0.45;
  if (bestMood === 'hyped' || bestMood === 'funny') energyScore += 0.3;
  if (bestMood === 'chill' || bestMood === 'deep') energyScore -= 0.15;
  if (category === 'vibe') energyScore += 0.15;
  energyScore = Math.max(0.1, Math.min(0.98, Number((energyScore + Math.min(0.15, exclCount * 0.04)).toFixed(2))));

  // High-Arousal score (emotion/debate/shock)
  let arousalHits = 0;
  for (const w of AROUSAL_WORDS) {
    if (lower.includes(w)) arousalHits += 1;
  }
  const capsCount = (raw.match(/[A-Z]{3,}/g) || []).length;
  let arousalScore = 0.25 + arousalHits * 0.16 + Math.min(0.2, exclCount * 0.06) + Math.min(0.18, capsCount * 0.06);
  if (bestMood === 'funny' || bestMood === 'hyped') arousalScore += 0.12;
  arousalScore = Math.max(0.1, Math.min(0.98, Number(arousalScore.toFixed(2))));

  const pace = energyScore >= 0.68 ? 'fast' : energyScore <= 0.38 ? 'calm' : 'medium';

  return { topics, mood: bestMood, energyScore, arousalScore, pace };
}

const DEFAULT_ACTION_WEIGHTS = { wWatch: 5.0, wDmShare: 4.5, wComment: 3.2, wLike: 1.2, wSkip: 4.2 };
const EMBEDDING_DIM = 64;

function fnv1aHash(str) {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function normalizeVector(vec) {
  let norm = 0;
  for (let i = 0; i < vec.length; i++) norm += vec[i] * vec[i];
  norm = Math.sqrt(norm);
  if (norm === 0) return vec;
  return vec.map((v) => Number((v / norm).toFixed(5)));
}

function computeDenseEmbedding(text = '', dim = EMBEDDING_DIM) {
  const vec = new Array(dim).fill(0);
  const tokens = String(text || '').toLowerCase().replace(/[^a-z0-9\s#@]/g, ' ').split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return vec;

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const idx = fnv1aHash(t) % dim;
    const sign = (fnv1aHash(t + '_s') & 1) ? 1 : -1;
    vec[idx] += sign * 1.0;

    if (i < tokens.length - 1) {
      const bg = `${t}_${tokens[i + 1]}`;
      const bIdx = fnv1aHash(bg) % dim;
      const bSign = (fnv1aHash(bg + '_s') & 1) ? 1 : -1;
      vec[bIdx] += bSign * 0.7;
    }
  }
  return normalizeVector(vec);
}

function cosineSim(vecA, vecB) {
  if (!Array.isArray(vecA) || !Array.isArray(vecB) || vecA.length === 0 || vecA.length !== vecB.length) return 0;
  let dot = 0;
  for (let i = 0; i < vecA.length; i++) dot += vecA[i] * vecB[i];
  return Number(Math.max(-1, Math.min(1, dot)).toFixed(4));
}

async function enrichPostMultimodalAsync(post) {
  const key = process.env.GEMINI_API_KEY;
  if (!key || !post || !post.id) return;

  const visionModel = process.env.GEMINI_VISION_MODEL || 'gemini-2.0-flash';
  const embedModel = process.env.GEMINI_EMBEDDING_MODEL || 'text-embedding-004';

  try {
    let visionInfo = null;
    if (post.media_type === 'image' && post.media_url && post.media_url.startsWith('http')) {
      const imgRes = await fetch(post.media_url);
      if (imgRes.ok) {
        const buf = Buffer.from(await imgRes.arrayBuffer());
        const mime = imgRes.headers.get('content-type') || 'image/jpeg';
        const prompt = 'Analyze this social post image. Return strictly JSON: {"topics":["topic1","topic2"],"mood":"chill|hyped|funny|deep|focus|inspire","arousalScore":0.5,"visualSummary":"short 6 word description"}';
        const gRes = await fetch(
          `https://generativelanguage.googleapis.com/v1beta/models/${visionModel}:generateContent?key=${key}`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              contents: [{
                parts: [
                  { text: prompt },
                  { inlineData: { mimeType: mime, data: buf.toString('base64') } }
                ]
              }]
            })
          }
        );
        const gData = await gRes.json();
        const rawText = gData.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const jsonMatch = rawText.match(/\{[\s\S]*\}/);
        if (jsonMatch) visionInfo = JSON.parse(jsonMatch[0]);
      }
    }

    const combinedText = [post.content || '', visionInfo?.visualSummary || '', ...(visionInfo?.topics || [])].filter(Boolean).join(' ');
    const vecHash64 = computeDenseEmbedding(combinedText, EMBEDDING_DIM);
    let vecNeural768 = [];
    if (combinedText.trim()) {
      const eRes = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${embedModel}:embedContent?key=${key}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ content: { parts: [{ text: combinedText.slice(0, 1000) }] } })
        }
      );
      const eData = await eRes.json();
      if (Array.isArray(eData.embedding?.values) && eData.embedding.values.length > 0) {
        vecNeural768 = normalizeVector(eData.embedding.values);
      }
    }

    const existing = getOrCreatePostMeta(post);
    const mergedTopics = visionInfo?.topics?.length ? [...new Set([...visionInfo.topics, ...existing.topics])].slice(0, 4) : existing.topics;
    const mergedMood = ALL_MOODS.includes(visionInfo?.mood) ? visionInfo.mood : existing.mood;
    const mergedArousal = visionInfo?.arousalScore !== undefined ? Number(visionInfo.arousalScore) : existing.arousalScore;

    db.prepare(`
      INSERT OR REPLACE INTO post_ml_metadata (post_id, topics_json, mood, energy_score, arousal_score, pace, embedding_json, vec_hash_64, vec_neural_768, computed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      post.id,
      JSON.stringify(mergedTopics),
      mergedMood,
      existing.energyScore,
      mergedArousal,
      existing.pace,
      JSON.stringify(vecHash64),
      JSON.stringify(vecHash64),
      JSON.stringify(vecNeural768),
      Date.now()
    );
  } catch {
    // Non-blocking multimodal enrichment
  }
}

function getOrCreatePostMeta(post) {
  if (!post || !post.id) {
    return { topics: ['general'], mood: 'chill', energyScore: 0.5, arousalScore: 0.3, pace: 'medium', vecHash64: [], vecNeural768: [] };
  }
  const existing = db.prepare('SELECT * FROM post_ml_metadata WHERE post_id = ?').get(post.id);
  if (existing && existing.arousal_score !== undefined && existing.pace) {
    let vecHash64 = safeParseJson(existing.vec_hash_64, []);
    if (!Array.isArray(vecHash64) || vecHash64.length !== EMBEDDING_DIM) {
      vecHash64 = computeDenseEmbedding(post.content || '', EMBEDDING_DIM);
      try {
        db.prepare('UPDATE post_ml_metadata SET vec_hash_64 = ? WHERE post_id = ?').run(JSON.stringify(vecHash64), post.id);
      } catch {}
    }
    const vecNeural768 = safeParseJson(existing.vec_neural_768, []);
    return {
      topics: safeParseJson(existing.topics_json, ['general']),
      mood: existing.mood || 'chill',
      energyScore: Number(existing.energy_score || 0.5),
      arousalScore: Number(existing.arousal_score || 0.4),
      pace: existing.pace || 'medium',
      vecHash64,
      vecNeural768: Array.isArray(vecNeural768) ? vecNeural768 : []
    };
  }
  const computed = classifyContent(post.content || '', post.category || 'post');
  const vecHash64 = computeDenseEmbedding(`${post.content || ''} ${computed.topics.join(' ')} ${computed.mood}`, EMBEDDING_DIM);
  try {
    db.prepare(`
      INSERT OR REPLACE INTO post_ml_metadata (post_id, topics_json, mood, energy_score, arousal_score, pace, embedding_json, vec_hash_64, vec_neural_768, computed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, '[]', ?)
    `).run(
      post.id,
      JSON.stringify(computed.topics),
      computed.mood,
      computed.energyScore,
      computed.arousalScore,
      computed.pace,
      JSON.stringify(vecHash64),
      JSON.stringify(vecHash64),
      Date.now()
    );
  } catch {}
  return { ...computed, vecHash64, vecNeural768: [] };
}

function getTimeOfDayMoodPrior() {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 11) return 'focus';
  if (hour >= 11 && hour < 17) return 'inspire';
  if (hour >= 17 && hour < 21) return 'hyped';
  return 'chill';
}

function getOrCreateUserMlProfile(userId) {
  let row = db.prepare('SELECT * FROM user_ml_profiles WHERE user_id = ?').get(userId);
  const now = Date.now();
  if (!row) {
    const user = db.prepare('SELECT bio FROM users WHERE id = ?').get(userId);
    const bioClass = classifyContent(user?.bio || '', 'post');
    const initialTopics = {};
    for (const t of bioClass.topics) {
      if (t !== 'general') initialTopics[t] = 1.5;
    }
    const defaultMoodScores = { chill: 1, hyped: 1, funny: 1, deep: 1, focus: 1, inspire: 1 };
    const priorMood = getTimeOfDayMoodPrior();
    defaultMoodScores[priorMood] += 0.8;

    const variants = ['control', 'rl_retention', 'mindful_pacing'];
    const abVariant = variants[Math.floor(Math.random() * variants.length)];

    db.prepare(`
      INSERT OR IGNORE INTO user_ml_profiles (
        user_id, topic_weights_json, creator_weights_json, mood_scores_json,
        suppressed_topics_json, active_mood, inferred_mood, dopamine_mode,
        avg_dwell_ms, avg_scroll_velocity, skip_rate, total_signals,
        personalization_enabled, rl_state_json, frustration_threshold, ab_variant,
        last_learned_at, updated_at
      ) VALUES (?, ?, '{}', ?, '{}', 'auto', ?, 'balanced', 0, 0, 0, 0, 1, ?, 0.72, ?, ?, ?)
    `).run(
      userId,
      JSON.stringify(initialTopics),
      JSON.stringify(defaultMoodScores),
      priorMood,
      JSON.stringify({ sessionCount: 1, habitStability: 0.5, moodTransitions: {} }),
      abVariant,
      now,
      now
    );
    row = db.prepare('SELECT * FROM user_ml_profiles WHERE user_id = ?').get(userId);
  }

  return {
    userId: row.user_id,
    topicWeights: safeParseJson(row.topic_weights_json, {}),
    creatorWeights: safeParseJson(row.creator_weights_json, {}),
    moodScores: safeParseJson(row.mood_scores_json, { chill: 1, hyped: 1, funny: 1, deep: 1, focus: 1, inspire: 1 }),
    suppressedTopics: safeParseJson(row.suppressed_topics_json, {}),
    activeMood: row.active_mood || 'auto',
    inferredMood: row.inferred_mood || getTimeOfDayMoodPrior(),
    dopamineMode: row.dopamine_mode || 'balanced',
    avgDwellMs: Number(row.avg_dwell_ms || 0),
    avgScrollVelocity: Number(row.avg_scroll_velocity || 0),
    skipRate: Number(row.skip_rate || 0),
    totalSignals: Number(row.total_signals || 0),
    personalizationEnabled: row.personalization_enabled !== 0,
    rlState: safeParseJson(row.rl_state_json, { sessionCount: 1, habitStability: 0.5, moodTransitions: {} }),
    frustrationThreshold: Number(row.frustration_threshold || 0.72),
    abVariant: row.ab_variant || 'control',
    userVecHash64: safeParseJson(row.user_vec_hash_64, []),
    userVecNeural768: safeParseJson(row.user_vec_neural_768, []),
    actionWeights: safeParseJson(row.action_weights_json, DEFAULT_ACTION_WEIGHTS),
    modelVersion: Number(row.model_version || 1),
    lastLearnedAt: Number(row.last_learned_at || now),
    updatedAt: Number(row.updated_at || now)
  };
}

// Online Stochastic Gradient Descent (SGD) Weight Trainer with Clamping, Gradient Clipping & Prior Regularization
function trainUserActionWeights(userId) {
  const profile = getOrCreateUserMlProfile(userId);
  const events = db.prepare(`
    SELECT event_type, entity_id, dwell_ms, watch_pct
    FROM user_telemetry_events
    WHERE user_id = ? AND entity_id != ''
    ORDER BY created_at DESC
    LIMIT 80
  `).all(userId);

  if (events.length < 3) {
    return { weights: profile.actionWeights, modelVersion: profile.modelVersion, trainedOn: 0 };
  }

  const w = { ...DEFAULT_ACTION_WEIGHTS, ...(profile.actionWeights || {}) };
  const lr = 0.04; // Conservative learning rate to prevent single-session drift
  const priorPull = events.length < 50 ? 0.06 : 0.015; // Strong prior regularization during cold-start
  const clamp = (val) => Number(Math.max(0.2, Math.min(6.0, val)).toFixed(3));
  const clipGrad = (g) => Math.max(-0.5, Math.min(0.5, g));

  for (const evt of events) {
    const isPositive =
      ['vibe_replay', 'share', 'dm_share', 'save', 'comment', 'reaction', 'video_unmute', 'image_zoom', 'caption_expand'].includes(evt.event_type) ||
      (evt.event_type === 'dwell' && evt.dwell_ms >= 3500) ||
      (evt.event_type === 'vibe_watch' && evt.watch_pct >= 65);
    const isNegative =
      ['fast_swipe', 'skip', 'not_interested', 'comment_hesitation'].includes(evt.event_type) ||
      (evt.event_type === 'dwell' && evt.dwell_ms > 0 && evt.dwell_ms < 1300);

    if (!isPositive && !isNegative) continue;
    const y = isPositive ? 1 : 0;

    const fWatch = (evt.dwell_ms >= 3500 || evt.watch_pct >= 65 || evt.event_type === 'vibe_replay') ? 1 : 0.2;
    const fDmShare = (evt.event_type === 'dm_share' || evt.event_type === 'share') ? 1 : 0.1;
    const fComment = evt.event_type === 'comment' ? 1 : 0.1;
    const fLike = evt.event_type === 'reaction' ? 1 : 0.1;
    const fSkip = isNegative ? 1 : 0.05;

    const z = (w.wWatch * fWatch + w.wDmShare * fDmShare + w.wComment * fComment + w.wLike * fLike - w.wSkip * fSkip) / 10;
    const pred = sigmoid(z);
    const err = clipGrad(y - pred);

    w.wWatch = clamp(w.wWatch + lr * err * fWatch - priorPull * (w.wWatch - DEFAULT_ACTION_WEIGHTS.wWatch));
    w.wDmShare = clamp(w.wDmShare + lr * err * fDmShare - priorPull * (w.wDmShare - DEFAULT_ACTION_WEIGHTS.wDmShare));
    w.wComment = clamp(w.wComment + lr * err * fComment - priorPull * (w.wComment - DEFAULT_ACTION_WEIGHTS.wComment));
    w.wLike = clamp(w.wLike + lr * err * fLike - priorPull * (w.wLike - DEFAULT_ACTION_WEIGHTS.wLike));
    w.wSkip = clamp(w.wSkip - lr * err * fSkip - priorPull * (w.wSkip - DEFAULT_ACTION_WEIGHTS.wSkip));
  }

  const nextVersion = profile.modelVersion + 1;
  db.prepare(`
    UPDATE user_ml_profiles
    SET action_weights_json = ?, model_version = ?, updated_at = ?
    WHERE user_id = ?
  `).run(JSON.stringify(w), nextVersion, Date.now(), userId);

  return { weights: w, modelVersion: nextVersion, trainedOn: events.length };
}

function applyDecay(weightMap, decayFactor) {
  const next = {};
  for (const [k, v] of Object.entries(weightMap || {})) {
    const decayed = Number(v) * decayFactor;
    if (Math.abs(decayed) >= 0.05) {
      next[k] = Number(decayed.toFixed(4));
    }
  }
  return next;
}

// Engagement Depth & Hesitation / Micro-Interaction Signal Weights
function getSignalDelta(evt) {
  const type = evt.event_type;
  const dwellMs = Number(evt.dwell_ms || 0);
  const watchPct = Number(evt.watch_pct || 0);

  switch (type) {
    case 'dm_share':
      return 5.5;
    case 'vibe_replay':
      return 5.0;
    case 'share':
      return 4.5;
    case 'save':
      return 4.0;
    case 'comment':
      return 3.6;
    case 'video_unmute':
      return 2.4;
    case 'screenshot_attempt':
      return 2.2;
    case 'image_zoom':
      return 1.9;
    case 'caption_expand':
      return 1.7;
    case 'reaction':
      return 1.8; // Normal like/reaction is lower than deep engagement (watch/dm_share/comment)
    case 'vibe_watch':
      if (watchPct >= 80) return 4.0;
      if (watchPct >= 45) return 1.8;
      if (watchPct < 15 && dwellMs > 0 && dwellMs < 1500) return -1.8;
      return 0.5;
    case 'dwell':
      if (dwellMs >= 8000) return 2.8;
      if (dwellMs >= 3500) return 1.5;
      if (dwellMs > 0 && dwellMs < 1000) return -2.0; // Fast swipe (<1s)
      if (dwellMs > 0 && dwellMs < 1300) return -1.0;
      return 0.3;
    case 'fast_swipe':
      return -2.2;
    case 'comment_hesitation':
      return -1.4; // Typed & deleted without posting
    case 'skip':
      return -1.3;
    case 'not_interested':
      return -6.0;
    case 'search':
      return 2.2;
    case 'profile_visit':
      return 1.5;
    case 'group_join':
    case 'room_join':
      return 2.8;
    default:
      return 0.2;
  }
}

function ingestTelemetryBatch(userId, events = [], io = null) {
  const profile = getOrCreateUserMlProfile(userId);
  if (!profile.personalizationEnabled || !Array.isArray(events) || events.length === 0) {
    return profile;
  }

  const now = Date.now();
  const hoursSinceLast = Math.max(0, (now - profile.lastLearnedAt) / 3600000);
  const decay = Math.pow(0.985, Math.min(72, hoursSinceLast));

  const topicWeights = applyDecay(profile.topicWeights, decay);
  const creatorWeights = applyDecay(profile.creatorWeights, decay);
  const suppressedTopics = applyDecay(profile.suppressedTopics, Math.pow(0.96, Math.min(72, hoursSinceLast)));
  const moodScores = { ...profile.moodScores };
  for (const m of ALL_MOODS) {
    moodScores[m] = Math.max(0.2, Number(((moodScores[m] || 1) * Math.pow(0.97, Math.min(24, hoursSinceLast))).toFixed(4)));
  }

  const sv = getSessionVector(userId);
  sv.lastActive = now;

  const insertEvt = db.prepare(`
    INSERT INTO user_telemetry_events (
      id, user_id, event_type, entity_type, entity_id,
      dwell_ms, watch_pct, scroll_velocity, mood_context, metadata_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  let dwellSum = 0;
  let dwellCount = 0;
  let velSum = 0;
  let velCount = 0;
  let skipCount = 0;
  let viewLikeCount = 0;
  let userVec64 = Array.isArray(profile.userVecHash64) && profile.userVecHash64.length === EMBEDDING_DIM ? [...profile.userVecHash64] : [];
  let userVec768 = Array.isArray(profile.userVecNeural768) ? [...profile.userVecNeural768] : [];

  const seenInBatch = new Set();

  for (const raw of events.slice(0, 25)) {
    const eventType = String(raw.event_type || 'view').slice(0, 32);
    const entityType = String(raw.entity_type || 'post').slice(0, 24);
    const entityId = String(raw.entity_id || '').slice(0, 80);
    const dedupKey = `${eventType}:${entityId}`;
    if (entityId && seenInBatch.has(dedupKey)) continue;
    seenInBatch.add(dedupKey);
    const dwellMs = Math.max(0, Math.min(300000, Number(raw.dwell_ms || 0)));
    const watchPct = Math.max(0, Math.min(100, Number(raw.watch_pct || 0)));
    const scrollVelocity = Math.max(0, Math.min(10000, Number(raw.scroll_velocity || 0)));
    const moodContext = String(raw.mood_context || '').slice(0, 24);
    const meta = raw.metadata && typeof raw.metadata === 'object' ? raw.metadata : {};

    insertEvt.run(
      uuidv4(),
      userId,
      eventType,
      entityType,
      entityId,
      Math.round(dwellMs),
      watchPct,
      scrollVelocity,
      moodContext,
      JSON.stringify(meta),
      now
    );

    if (dwellMs > 0) {
      dwellSum += dwellMs;
      dwellCount += 1;
    }
    if (scrollVelocity > 0) {
      velSum += scrollVelocity;
      velCount += 1;
    }
    if (eventType === 'skip' || eventType === 'fast_swipe' || (eventType === 'dwell' && dwellMs > 0 && dwellMs < 1300)) {
      skipCount += 1;
      viewLikeCount += 1;
    } else if (['dwell', 'vibe_watch', 'reaction', 'comment', 'share', 'dm_share', 'vibe_replay'].includes(eventType)) {
      viewLikeCount += 1;
    }

    const delta = getSignalDelta({ event_type: eventType, dwell_ms: dwellMs, watch_pct: watchPct });
    let topics = Array.isArray(meta.topics) ? meta.topics : [];
    let postMood = meta.mood || '';
    let creatorId = meta.creatorId || '';

    if ((entityType === 'post' || entityType === 'vibe' || entityType === 'fragment') && entityId) {
      const postRow = db.prepare('SELECT id, user_id, content, category FROM posts WHERE id = ?').get(entityId);
      if (postRow) {
        creatorId = creatorId || postRow.user_id;
        const pMeta = getOrCreatePostMeta(postRow);
        if (topics.length === 0) topics = pMeta.topics;
        if (!postMood) postMood = pMeta.mood;
        if (Math.abs(delta) >= 0.8) {
          const sign = delta > 0 ? 1 : -0.4;
          if (Array.isArray(pMeta.vecHash64) && pMeta.vecHash64.length === EMBEDDING_DIM) {
            if (userVec64.length !== EMBEDDING_DIM) userVec64 = new Array(EMBEDDING_DIM).fill(0);
            for (let i = 0; i < EMBEDDING_DIM; i++) {
              userVec64[i] = userVec64[i] * 0.88 + pMeta.vecHash64[i] * 0.12 * sign;
            }
            userVec64 = normalizeVector(userVec64);
          }
          if (Array.isArray(pMeta.vecNeural768) && pMeta.vecNeural768.length > 0) {
            if (userVec768.length !== pMeta.vecNeural768.length) userVec768 = new Array(pMeta.vecNeural768.length).fill(0);
            for (let i = 0; i < pMeta.vecNeural768.length; i++) {
              userVec768[i] = userVec768[i] * 0.88 + pMeta.vecNeural768[i] * 0.12 * sign;
            }
            userVec768 = normalizeVector(userVec768);
          }
        }
      }
    } else if (entityType === 'search' && meta.query) {
      const qClass = classifyContent(meta.query, 'post');
      topics = qClass.topics;
      postMood = qClass.mood;
    } else if (meta.text) {
      const tClass = classifyContent(meta.text, entityType);
      if (topics.length === 0) topics = tClass.topics;
      if (!postMood) postMood = tClass.mood;
    }

    for (const t of topics) {
      if (!t || t === 'general') continue;
      if (eventType === 'not_interested') {
        suppressedTopics[t] = Number(((suppressedTopics[t] || 0) + 3.5).toFixed(3));
        topicWeights[t] = Number(((topicWeights[t] || 0) - 3.0).toFixed(3));
        sv.topicWeights[t] = (sv.topicWeights[t] || 0) - 3.0;
      } else {
        topicWeights[t] = Number(Math.max(-5, Math.min(40, (topicWeights[t] || 0) + delta)).toFixed(3));
        sv.topicWeights[t] = Number(Math.max(-5, Math.min(20, (sv.topicWeights[t] || 0) + delta * 1.15)).toFixed(3));
      }
    }

    if (creatorId && creatorId !== userId) {
      const cDelta = eventType === 'not_interested' ? -4.5 : delta * 0.75;
      creatorWeights[creatorId] = Number(Math.max(-10, Math.min(40, (creatorWeights[creatorId] || 0) + cDelta)).toFixed(3));
    }

    if (postMood && ALL_MOODS.includes(postMood) && delta > 0) {
      moodScores[postMood] = Number(Math.min(35, (moodScores[postMood] || 1) + delta * 0.45).toFixed(3));
      sv.moodCounts[postMood] = (sv.moodCounts[postMood] || 0) + 1;
    }
    if (moodContext && ALL_MOODS.includes(moodContext)) {
      moodScores[moodContext] = Number(Math.min(35, (moodScores[moodContext] || 1) + 0.35).toFixed(3));
    }

    sv.recentActions.push({ eventType, entityId, topics, postMood, ts: now });
    if (sv.recentActions.length > 15) sv.recentActions.shift();
  }

  const nextAvgDwell = dwellCount > 0
    ? Math.round(profile.avgDwellMs * 0.7 + (dwellSum / dwellCount) * 0.3)
    : profile.avgDwellMs;
  const nextAvgVel = velCount > 0
    ? Math.round(profile.avgScrollVelocity * 0.7 + (velSum / velCount) * 0.3)
    : profile.avgScrollVelocity;
  const batchSkipRate = viewLikeCount > 0 ? skipCount / viewLikeCount : profile.skipRate;
  const nextSkipRate = Number((profile.skipRate * 0.7 + batchSkipRate * 0.3).toFixed(3));

  const timePrior = getTimeOfDayMoodPrior();
  const moodCandidates = { ...moodScores };
  moodCandidates[timePrior] = (moodCandidates[timePrior] || 1) + 0.7;
  // Blend session mood strongly for real-time mood shift
  for (const [sm, cnt] of Object.entries(sv.moodCounts)) {
    moodCandidates[sm] = (moodCandidates[sm] || 1) + cnt * 0.9;
  }
  if (nextAvgVel > 1600 || nextSkipRate > 0.55) {
    moodCandidates.funny = (moodCandidates.funny || 1) + 1.1;
    moodCandidates.hyped = (moodCandidates.hyped || 1) + 0.8;
  } else if (nextAvgDwell > 5500) {
    moodCandidates.deep = (moodCandidates.deep || 1) + 0.9;
    moodCandidates.chill = (moodCandidates.chill || 1) + 0.8;
  }

  let inferredMood = timePrior;
  let maxMoodScore = -Infinity;
  for (const [m, score] of Object.entries(moodCandidates)) {
    if (score > maxMoodScore) {
      maxMoodScore = score;
      inferredMood = m;
    }
  }

  // Long-Term RL Habit & Mood-Transition Q-Update
  const rlState = {
    sessionCount: Number(profile.rlState?.sessionCount || 1) + (hoursSinceLast > 0.5 ? 1 : 0),
    habitStability: Number(
      Math.max(
        0.1,
        Math.min(
          0.99,
          (profile.rlState?.habitStability || 0.5) * 0.8 + (1 - nextSkipRate) * 0.2
        )
      ).toFixed(3)
    ),
    moodTransitions: { ...(profile.rlState?.moodTransitions || {}) }
  };
  const prevMood = profile.inferredMood || timePrior;
  if (prevMood !== inferredMood) {
    const transKey = `${prevMood}->${inferredMood}`;
    rlState.moodTransitions[transKey] = Number(
      ((rlState.moodTransitions[transKey] || 0) + (1 - nextSkipRate)).toFixed(2)
    );
  }

  const nextFrustrationThresh = Number(
    Math.max(0.45, Math.min(0.9, profile.frustrationThreshold * 0.9 + (1 - nextSkipRate * 0.35) * 0.1)).toFixed(3)
  );

  const totalSignals = profile.totalSignals + events.length;
  db.prepare(`
    UPDATE user_ml_profiles
    SET topic_weights_json = ?,
        creator_weights_json = ?,
        mood_scores_json = ?,
        suppressed_topics_json = ?,
        inferred_mood = ?,
        avg_dwell_ms = ?,
        avg_scroll_velocity = ?,
        skip_rate = ?,
        total_signals = ?,
        rl_state_json = ?,
        frustration_threshold = ?,
        user_embedding_json = ?,
        user_vec_hash_64 = ?,
        user_vec_neural_768 = ?,
        last_learned_at = ?,
        updated_at = ?
    WHERE user_id = ?
  `).run(
    JSON.stringify(topicWeights),
    JSON.stringify(creatorWeights),
    JSON.stringify(moodScores),
    JSON.stringify(suppressedTopics),
    inferredMood,
    nextAvgDwell,
    nextAvgVel,
    nextSkipRate,
    totalSignals,
    JSON.stringify(rlState),
    nextFrustrationThresh,
    JSON.stringify(userVec64),
    JSON.stringify(userVec64),
    JSON.stringify(userVec768),
    now,
    now,
    userId
  );

  // Auto-run Online SGD weight trainer every 8 signals
  if (Math.floor(totalSignals / 8) > Math.floor(profile.totalSignals / 8)) {
    trainUserActionWeights(userId);
  }

  const updated = getOrCreateUserMlProfile(userId);
  if (io) {
    io.to(`user:${userId}`).emit('ml:profile_updated', formatProfileSummary(updated));
  }
  return updated;
}

function computeFrustrationAndFatigue(sv, profile) {
  const recent = sv.recentActions || [];
  const last6 = recent.slice(-6);
  let skips = 0;
  for (const a of last6) {
    if (a.eventType === 'fast_swipe' || a.eventType === 'skip' || a.eventType === 'not_interested' || a.eventType === 'comment_hesitation') {
      skips += 1;
    }
  }
  const frustrationScore = Number((last6.length > 0 ? skips / last6.length : profile.skipRate * 0.5).toFixed(2));
  const nearBreakingPoint = frustrationScore >= (profile.frustrationThreshold || 0.72) * 0.85;

  // Prefrontal Fatigue: >= 4 distinct emotional moods in rapid succession (< 30s)
  const now = Date.now();
  const rapid = recent.filter((a) => now - a.ts <= 30000 && a.postMood);
  const distinctMoods = new Set(rapid.map((a) => a.postMood));
  const prefrontalFatigue = distinctMoods.size >= 4;

  return { frustrationScore, nearBreakingPoint, prefrontalFatigue };
}

const lookalikeCache = new Map(); // Map<userId, { topics: {}, computedAt: number }>
const LOOKALIKE_TTL_MS = 6 * 60 * 60 * 1000;

function getLookalikeCohortTopics(userId, myTopics = {}) {
  const cached = lookalikeCache.get(userId);
  if (cached && Date.now() - cached.computedAt < LOOKALIKE_TTL_MS) {
    return cached.topics;
  }

  const myEntries = Object.entries(myTopics).filter(([, w]) => w > 0.2);
  if (myEntries.length === 0) return {};
  const myNorm = Math.sqrt(myEntries.reduce((s, [, w]) => s + w * w, 0));
  if (myNorm === 0) return {};

  const others = db.prepare('SELECT user_id, topic_weights_json FROM user_ml_profiles WHERE user_id != ? LIMIT 100').all(userId);
  const cohortTopics = {};

  for (const row of others) {
    const vec = safeParseJson(row.topic_weights_json, {});
    const entries = Object.entries(vec).filter(([, w]) => w > 0.2);
    if (entries.length === 0) continue;
    const otherNorm = Math.sqrt(entries.reduce((s, [, w]) => s + w * w, 0));
    if (otherNorm === 0) continue;

    let dot = 0;
    for (const [t, w] of myEntries) {
      if (vec[t]) dot += w * vec[t];
    }
    const sim = dot / (myNorm * otherNorm);
    if (sim >= 0.4) {
      for (const [t, w] of entries) {
        if (!myTopics[t] || myTopics[t] < 0.8) {
          cohortTopics[t] = Number(((cohortTopics[t] || 0) + w * sim).toFixed(2));
        }
      }
    }
  }
  lookalikeCache.set(userId, { topics: cohortTopics, computedAt: Date.now() });
  return cohortTopics;
}

function getLocalProximitySet(userId) {
  const set = new Set();
  try {
    const me = db.prepare('SELECT location FROM users WHERE id = ?').get(userId);
    const myCity = (me?.location || '').split(',')[0].trim().toLowerCase();
    if (!myCity) return set;
    const rows = db.prepare('SELECT id, location FROM users WHERE id != ?').all(userId);
    for (const r of rows) {
      const city = (r.location || '').split(',')[0].trim().toLowerCase();
      if (city && city === myCity) set.add(r.id);
    }
  } catch {}
  return set;
}

function getAbExperimentMetrics() {
  const rows = db.prepare(`
    SELECT ab_variant,
           COUNT(*) AS users,
           AVG(avg_dwell_ms) AS avgDwellMs,
           AVG(skip_rate) AS avgSkipRate,
           SUM(total_signals) AS totalSignals
    FROM user_ml_profiles
    GROUP BY ab_variant
  `).all();
  return rows.map((r) => ({
    variant: r.ab_variant || 'control',
    users: Number(r.users || 0),
    avgDwellMs: Math.round(Number(r.avgDwellMs || 0)),
    avgSkipRate: Number(Number(r.avgSkipRate || 0).toFixed(3)),
    totalSignals: Number(r.totalSignals || 0)
  }));
}

function formatProfileSummary(profile) {
  const topTopics = Object.entries(profile.topicWeights || {})
    .filter(([, w]) => w > 0.2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([topic, weight]) => ({ topic, weight: Number(weight.toFixed(2)) }));

  const sv = getSessionVector(profile.userId);
  const sessionTopics = Object.entries(sv.topicWeights || {})
    .filter(([, w]) => w > 0.2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([topic, weight]) => ({ topic, weight: Number(weight.toFixed(2)) }));

  const { frustrationScore, nearBreakingPoint, prefrontalFatigue } = computeFrustrationAndFatigue(sv, profile);
  const lookalikeMap = getLookalikeCohortTopics(profile.userId, profile.topicWeights);
  const lookalikeTopics = Object.entries(lookalikeMap)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 4)
    .map(([topic, score]) => ({ topic, score }));

  const effectiveMood = profile.activeMood !== 'auto' ? profile.activeMood : profile.inferredMood;
  const doomScrollDetected = profile.skipRate > 0.55 || profile.avgScrollVelocity > 1700;

  return {
    activeMood: profile.activeMood,
    inferredMood: profile.inferredMood,
    effectiveMood,
    dopamineMode: profile.dopamineMode,
    personalizationEnabled: profile.personalizationEnabled,
    abVariant: profile.abVariant,
    rlHabitScore: Math.round((profile.rlState?.habitStability || 0.5) * 100),
    sessionCount: profile.rlState?.sessionCount || 1,
    actionWeights: profile.actionWeights,
    modelVersion: profile.modelVersion,
    embeddingDims: (profile.userVecNeural768?.length || 0) > 0 ? profile.userVecNeural768.length : (profile.userVecHash64?.length || 0),
    frustrationScore,
    frustrationThreshold: profile.frustrationThreshold,
    nearBreakingPoint,
    prefrontalFatigue,
    topTopics,
    sessionTopics,
    lookalikeTopics,
    moodScores: profile.moodScores,
    avgDwellMs: Math.round(profile.avgDwellMs),
    avgScrollVelocity: Math.round(profile.avgScrollVelocity),
    skipRate: profile.skipRate,
    totalSignals: profile.totalSignals,
    doomScrollDetected,
    lastLearnedAt: profile.lastLearnedAt
  };
}

function getSocialAffinityMap(userId) {
  const map = new Map();
  try {
    const dmRows = db.prepare(`
      SELECT CASE WHEN sender_id = ? THEN receiver_id ELSE sender_id END AS peer_id, COUNT(*) AS cnt
      FROM messages
      WHERE sender_id = ? OR receiver_id = ?
      GROUP BY peer_id
    `).all(userId, userId, userId);
    for (const r of dmRows) {
      map.set(r.peer_id, (map.get(r.peer_id) || 0) + Math.min(6, r.cnt * 0.35));
    }
  } catch {}
  return map;
}

function sigmoid(x) {
  return 1 / (1 + Math.exp(-x));
}

// 4-Stage Multi-Stage Recommendation Funnel
function rankPostsForUser(userId, posts, options = {}) {
  const t0 = Date.now();
  const profile = getOrCreateUserMlProfile(userId);
  const sv = getSessionVector(userId);
  const requestedMood = options.mood && ALL_MOODS.includes(options.mood) ? options.mood : null;
  const effectiveMood = requestedMood || (profile.activeMood !== 'auto' ? profile.activeMood : profile.inferredMood);
  const dopamineMode = profile.dopamineMode || 'balanced';
  const doomScrollActive = profile.skipRate > 0.55 || profile.avgScrollVelocity > 1700;
  const isLateNight = new Date().getHours() >= 22 || new Date().getHours() < 5;
  const networkType = options.networkType || 'wifi';

  const cfSet = new Set(
    db.prepare(`SELECT target_id FROM user_relations WHERE user_id = ? AND type = 'close_friend'`).all(userId).map((r) => r.target_id)
  );
  const followSet = new Set(
    db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(userId).map((r) => r.following_id)
  );
  const dmAffinityMap = getSocialAffinityMap(userId);
  const localProximitySet = getLocalProximitySet(userId);
  const lookalikeTopics = getLookalikeCohortTopics(userId, profile.topicWeights);
  const { nearBreakingPoint, prefrontalFatigue } = computeFrustrationAndFatigue(sv, profile);

  // STAGE 1: Candidate Generation (Social Graph + Topic Retrieval + Fresh Velocity)
  const stage1Candidates = posts.slice(0, 150);

  // STAGE 2: Deep Ranking (Action Probability Model)
  const now = Date.now();
  const stage2Ranked = stage1Candidates.map((post, idx) => {
    const meta = getOrCreatePostMeta(post);
    const ageHours = Math.max(0.2, (now - Number(post.created_at || now)) / 3600000);

    // Blend 65% long-term topic weights + 35% real-time session vector
    let topicAffinity = 0;
    let bestTopic = meta.topics[0] || 'general';
    let bestTopicW = 0;
    let suppressedPenalty = 0;

    for (const t of meta.topics) {
      const longW = Number(profile.topicWeights[t] || 0);
      const sessW = Number(sv.topicWeights[t] || 0);
      const blendedW = longW * 0.65 + sessW * 0.35;
      topicAffinity += blendedW;
      if (blendedW > bestTopicW) {
        bestTopicW = blendedW;
        bestTopic = t;
      }
      suppressedPenalty += Number(profile.suppressedTopics[t] || 0) * 3.8;
    }

    const isCf = cfSet.has(post.user_id);
    const isFollowing = followSet.has(post.user_id);
    const dmBoost = dmAffinityMap.get(post.user_id) || 0;
    const creatorAffinity = Number(profile.creatorWeights[post.user_id] || 0) + dmBoost + (isCf ? 5.5 : isFollowing ? 2.2 : 0);

    const moodMatched = meta.mood === effectiveMood;
    const rawEng = (post.totalReactions || 0) * 2 + (post.totalComments || 0) * 3 + (post.shares_count || 0) * 4;
    const velocity = rawEng / Math.pow(ageHours + 2, 1.15);

    // Predicted Action Probabilities P(watch), P(dm_share), P(comment), P(like), P(skip)
    const pWatch = sigmoid((topicAffinity * 0.35 + (moodMatched ? 1.2 : 0) + (meta.energyScore - 0.4) * 1.1) - 0.3);
    const pDmShare = sigmoid((creatorAffinity * 0.25 + meta.arousalScore * 1.4 + (isCf ? 1.0 : 0)) - 1.0);
    const pComment = sigmoid((meta.arousalScore * 1.5 + (post.content?.includes('?') ? 0.8 : 0) + topicAffinity * 0.2) - 0.8);
    const pLike = sigmoid((velocity * 0.2 + creatorAffinity * 0.2) - 0.2);
    const pSkip = sigmoid((suppressedPenalty * 0.4 + (meta.topics[0] === 'general' && !moodMatched ? 0.6 : -0.4)) - 0.3);

    // Multi-action weighted score using user's SGD-learned weights
    const aw = profile.actionWeights || DEFAULT_ACTION_WEIGHTS;
    let actionScore = (aw.wWatch || 5.0) * pWatch + (aw.wDmShare || 4.5) * pDmShare + (aw.wComment || 3.2) * pComment + (aw.wLike || 1.2) * pLike - (aw.wSkip || 4.2) * pSkip;

    // Dual-Space Vector Cosine Similarity (match 768-dim neural with 768-dim, or 64-dim hash with 64-dim)
    const useNeural =
      Array.isArray(profile.userVecNeural768) &&
      profile.userVecNeural768.length > 0 &&
      Array.isArray(meta.vecNeural768) &&
      meta.vecNeural768.length === profile.userVecNeural768.length;
    const vectorSim = useNeural
      ? cosineSim(profile.userVecNeural768, meta.vecNeural768)
      : cosineSim(profile.userVecHash64, meta.vecHash64);
    const vectorBoost = vectorSim * 4.5;

    // Context & Device Signals (Late night chill / Wi-Fi HD video)
    let contextBoost = 0;
    if (isLateNight && (meta.mood === 'chill' || meta.mood === 'deep')) contextBoost += 1.8;
    if (networkType === 'wifi' && post.media_type === 'video') contextBoost += 0.9;
    if (networkType === '3g' && post.media_type === 'video') contextBoost -= 1.0;

    // Dopamine Mode & High-Arousal Amplification
    let dopamineBoost = 0;
    let doomScrollGuard = false;
    if (dopamineMode === 'high_energy') {
      dopamineBoost = meta.energyScore * 3.5 + meta.arousalScore * 2.8 + (post.category === 'vibe' ? 2.0 : 0);
    } else if (dopamineMode === 'calm_focus') {
      dopamineBoost = (1 - meta.energyScore) * 3.5 - meta.arousalScore * 1.8 + (isCf ? 2.8 : 0);
    } else {
      if (doomScrollActive && (isCf || meta.mood === 'inspire' || meta.mood === 'chill')) {
        dopamineBoost = 3.8;
        doomScrollGuard = true;
      } else {
        dopamineBoost = meta.arousalScore * 1.5 + meta.energyScore * 1.2;
      }
    }

    const isExploration = bestTopicW < 0.4 && (idx % 5 === 2);
    const explorationBoost = isExploration ? 2.8 : 0;

    // Lookalike Cohort Prediction & Proximity Co-Location Boost
    let cohortBoost = 0;
    let cohortPredicted = false;
    for (const t of meta.topics) {
      if (lookalikeTopics[t]) {
        cohortBoost += Math.min(3.5, lookalikeTopics[t] * 0.8);
        cohortPredicted = true;
      }
    }
    const proximityBoost = localProximitySet.has(post.user_id) ? 1.8 : 0;

    // Transparent Manual "Heating" / Boost Knob
    const boostFactor = Number(post.boost_factor || 1.0);
    const isBoosted = boostFactor > 1.05;
    const heatingBoost = isBoosted ? (boostFactor - 1.0) * 4.5 : 0;

    // Prefrontal Fatigue Stabilization & Frustration Recovery Injection
    let stabilityBoost = 0;
    if (prefrontalFatigue && (meta.mood === 'chill' || meta.mood === 'inspire' || meta.pace === 'calm')) {
      stabilityBoost += 4.0;
    }
    const isRecoveryPost = nearBreakingPoint && (isCf || bestTopicW >= 1.5);
    if (isRecoveryPost) stabilityBoost += 5.5;

    // A/B Variant subtle tuning
    const variantBoost = profile.abVariant === 'rl_retention'
      ? (profile.rlState?.habitStability || 0.5) * 2.0
      : profile.abVariant === 'mindful_pacing' && meta.pace !== 'fast'
      ? 1.5
      : 0;

    const totalScore = profile.personalizationEnabled
      ? actionScore + vectorBoost + topicAffinity * 1.1 + creatorAffinity * 1.0 + contextBoost + dopamineBoost + velocity * 0.9 + explorationBoost + cohortBoost + proximityBoost + heatingBoost + stabilityBoost + variantBoost - suppressedPenalty
      : velocity * 1.5 + (isCf ? 4 : isFollowing ? 2 : 0) + heatingBoost;

    const matchPct = Math.max(64, Math.min(99, Math.round(68 + Math.tanh(totalScore / 15) * 31)));

    let reason = `${matchPct}% Match`;
    if (isBoosted) {
      reason = `🔥 Boosted · ${matchPct}% Match`;
    } else if (isRecoveryPost) {
      reason = `${matchPct}% Match · Frustration Recovery Pick`;
    } else if (prefrontalFatigue && meta.pace === 'calm') {
      reason = `${matchPct}% Match · Cognitive Calm`;
    } else if (doomScrollGuard) {
      reason = `${matchPct}% Match · Mindful Mix (${isCf ? 'Close Friend' : meta.mood})`;
    } else if (cohortPredicted && bestTopicW < 0.8) {
      reason = `${matchPct}% Match · Lookalike Cohort Prediction`;
    } else if (moodMatched && bestTopic !== 'general') {
      reason = `${matchPct}% Match · ${effectiveMood} mood · ${bestTopic}`;
    } else if (isCf) {
      reason = `${matchPct}% Match · Inner Circle`;
    } else if (isExploration) {
      reason = `${matchPct}% Match · Fresh Discovery`;
    } else if (bestTopic !== 'general') {
      reason = `${matchPct}% Match · ${bestTopic}`;
    }

    return {
      ...post,
      _mlScore: totalScore,
      _primaryTopic: bestTopic,
      mlMeta: {
        matchScore: matchPct,
        reason,
        mood: meta.mood,
        topics: meta.topics,
        energyScore: meta.energyScore,
        arousalScore: meta.arousalScore,
        pace: meta.pace,
        pWatch: Number(pWatch.toFixed(2)),
        pDmShare: Number(pDmShare.toFixed(2)),
        vectorSim,
        isExploration,
        doomScrollGuard,
        cohortPredicted,
        isBoosted,
        isRecoveryPost
      }
    };
  });

  stage2Ranked.sort((a, b) => b._mlScore - a._mlScore || (b.created_at - a.created_at));

  // STAGE 3: Re-Ranking & Integrity Layer (No back-to-back same creator + Topic diversity + 12% Epsilon-Greedy cold-start slot)
  const pool = [...stage2Ranked];
  const diversified = [];
  let slotIdx = 0;
  while (pool.length > 0) {
    const prev = diversified[diversified.length - 1];
    const prev2 = diversified[diversified.length - 2];
    let pickIdx = 0;

    // Every 7th slot (~14%): Epsilon-Greedy cold-start exploration for fresh/low-engagement posts
    if (slotIdx > 0 && slotIdx % 7 === 0) {
      const coldIdx = pool.findIndex(
        (c) => (c.totalReactions || 0) + (c.totalComments || 0) <= 1 && (!prev || c.user_id !== prev.user_id)
      );
      if (coldIdx >= 0) {
        const picked = pool.splice(coldIdx, 1)[0];
        picked.mlMeta.isExploration = true;
        picked.mlMeta.reason = `${picked.mlMeta.matchScore}% Match · Fresh Exploration`;
        diversified.push(picked);
        slotIdx += 1;
        continue;
      }
    }

    if (prev) {
      for (let i = 0; i < Math.min(pool.length, 8); i++) {
        const cand = pool[i];
        const sameCreator = cand.user_id === prev.user_id;
        const threeSameTopic = prev2 && cand._primaryTopic === prev._primaryTopic && prev._primaryTopic === prev2._primaryTopic;
        if (!sameCreator && !threeSameTopic) {
          pickIdx = i;
          break;
        }
      }
    }
    diversified.push(pool.splice(pickIdx, 1)[0]);
    slotIdx += 1;
  }

  const latencyMs = Math.max(1, Date.now() - t0);
  return {
    posts: diversified.map(({ _mlScore, _primaryTopic, ...rest }) => rest),
    effectiveMood,
    dopamineMode,
    doomScrollActive,
    pipelineStats: {
      stage1Candidates: stage1Candidates.length,
      stage2Ranked: stage2Ranked.length,
      stage3Diversified: diversified.length,
      latencyMs,
      sessionTopicsCount: Object.keys(sv.topicWeights).length,
      prefrontalFatigue,
      nearBreakingPoint
    }
  };
}

function buildUserTopicVector(targetUserId) {
  const mlRow = db.prepare('SELECT topic_weights_json FROM user_ml_profiles WHERE user_id = ?').get(targetUserId);
  const vec = mlRow ? safeParseJson(mlRow.topic_weights_json, {}) : {};
  const recentPosts = db.prepare('SELECT id, content, category FROM posts WHERE user_id = ? ORDER BY created_at DESC LIMIT 12').all(targetUserId);
  for (const p of recentPosts) {
    const meta = getOrCreatePostMeta(p);
    for (const t of meta.topics) {
      if (t !== 'general') vec[t] = (vec[t] || 0) + 1.2;
    }
  }
  return vec;
}

function rankUsersForExplore(userId, users) {
  const profile = getOrCreateUserMlProfile(userId);
  const myTopics = profile.topicWeights || {};
  const me = db.prepare('SELECT location FROM users WHERE id = ?').get(userId);
  const myCity = (me?.location || '').split(',')[0].trim().toLowerCase();
  const dmMap = getSocialAffinityMap(userId);

  const myFollowing = new Set(
    db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(userId).map((r) => r.following_id)
  );

  const enriched = users.map((u) => {
    const theirTopics = buildUserTopicVector(u.id);
    const sharedTopics = [];
    let overlapScore = 0;

    for (const [t, w] of Object.entries(theirTopics)) {
      if (myTopics[t] && myTopics[t] > 0) {
        overlapScore += Math.min(myTopics[t], w);
        sharedTopics.push(t);
      }
    }

    const theirFollowers = db.prepare('SELECT follower_id FROM follows WHERE following_id = ?').all(u.id).map((r) => r.follower_id);
    const mutualCount = theirFollowers.filter((fid) => myFollowing.has(fid)).length;

    const theirCity = (u.location || '').split(',')[0].trim().toLowerCase();
    const sameCity = !!(myCity && theirCity && myCity === theirCity);

    const raw = overlapScore * 2.2 + mutualCount * 2.5 + (sameCity ? 3.0 : 0) + (dmMap.get(u.id) || 0) + (profile.creatorWeights[u.id] || 0);
    const compatibilityScore = Math.max(58, Math.min(99, Math.round(62 + Math.tanh(raw / 10) * 37)));

    const reasons = [];
    if (sharedTopics.length > 0) reasons.push(`Shared: ${sharedTopics.slice(0, 2).join(', ')}`);
    if (mutualCount > 0) reasons.push(`${mutualCount} mutual${mutualCount > 1 ? 's' : ''}`);
    if (sameCity) reasons.push('Same city');
    if (reasons.length === 0) reasons.push('Rising creator');

    return {
      ...u,
      compatibilityScore,
      sharedTopics: sharedTopics.slice(0, 3),
      matchReason: reasons.join(' · ')
    };
  });

  enriched.sort((a, b) => b.compatibilityScore - a.compatibilityScore);
  return enriched;
}

function rankNotifications(userId, notifications) {
  const profile = getOrCreateUserMlProfile(userId);
  const cfSet = new Set(
    db.prepare(`SELECT target_id FROM user_relations WHERE user_id = ? AND type = 'close_friend'`).all(userId).map((r) => r.target_id)
  );
  const dmMap = getSocialAffinityMap(userId);

  const ranked = notifications.map((n) => {
    const isCf = cfSet.has(n.actor_id);
    const creatorW = Number(profile.creatorWeights[n.actor_id] || 0) + (dmMap.get(n.actor_id) || 0);
    let typeBase = 2;
    if (n.type === 'call' || n.type === 'mention' || n.type === 'reply') typeBase = 6;
    else if (n.type === 'comment' || n.type === 'follow') typeBase = 4;
    else if (n.type === 'reaction') typeBase = 1.5;

    const priorityScore = typeBase + (isCf ? 5 : 0) + Math.min(4, creatorW * 0.4) + (n.is_read ? -3 : 2);
    const priorityTier = priorityScore >= 7.5 ? 'high' : priorityScore >= 4 ? 'normal' : 'digest';
    const priorityReason = isCf
      ? 'Inner Circle Priority'
      : n.type === 'comment' || n.type === 'reply'
      ? 'Direct Conversation'
      : creatorW > 2
      ? 'Frequent Connection'
      : 'Batched Digest';

    return {
      ...n,
      priorityScore: Number(priorityScore.toFixed(2)),
      priorityTier,
      priorityReason
    };
  });

  ranked.sort((a, b) => {
    if (a.is_read !== b.is_read) return a.is_read ? 1 : -1;
    return b.priorityScore - a.priorityScore || (b.created_at - a.created_at);
  });

  return ranked;
}

function rankGroupsForUser(userId, groups) {
  const profile = getOrCreateUserMlProfile(userId);
  const effectiveMood = profile.activeMood !== 'auto' ? profile.activeMood : profile.inferredMood;

  return groups
    .map((g) => {
      const meta = classifyContent(`${g.name || ''} ${g.description || ''}`, 'post');
      let score = 0;
      for (const t of meta.topics) {
        score += Number(profile.topicWeights[t] || 0) * 1.8;
      }
      if (meta.mood === effectiveMood) score += 3.5;
      score += Math.min(4, (g.memberCount || 0) * 0.4);

      const matchScore = Math.max(60, Math.min(99, Math.round(65 + Math.tanh(score / 10) * 34)));
      const matchReason = meta.mood === effectiveMood
        ? `${matchScore}% Match · Fits your ${effectiveMood} mood`
        : meta.topics[0] !== 'general'
        ? `${matchScore}% Match · ${meta.topics[0]}`
        : `${matchScore}% Match · Active community`;

      return { ...g, matchScore, matchReason, topics: meta.topics, mood: meta.mood };
    })
    .sort((a, b) => b.matchScore - a.matchScore);
}

function rankLiveStreamsForUser(userId, streams) {
  const profile = getOrCreateUserMlProfile(userId);
  const effectiveMood = profile.activeMood !== 'auto' ? profile.activeMood : profile.inferredMood;

  return streams
    .map((s) => {
      const meta = classifyContent(s.title || '', 'vibe');
      const creatorW = Number(profile.creatorWeights[s.host_id] || 0);
      let topicW = 0;
      for (const t of meta.topics) topicW += Number(profile.topicWeights[t] || 0);
      const score = creatorW * 1.5 + topicW * 1.4 + (meta.mood === effectiveMood ? 4 : 0);
      const matchScore = Math.max(62, Math.min(99, Math.round(66 + Math.tanh(score / 10) * 33)));
      return {
        ...s,
        matchScore,
        mood: meta.mood,
        topics: meta.topics,
        matchReason: meta.mood === effectiveMood ? `${matchScore}% Match · ${effectiveMood} vibe` : `${matchScore}% Vibe Match`
      };
    })
    .sort((a, b) => b.matchScore - a.matchScore);
}

function getSmartRepliesForUser(userId, lastMessage = '', peerId = '') {
  const profile = getOrCreateUserMlProfile(userId);
  const effectiveMood = profile.activeMood !== 'auto' ? profile.activeMood : profile.inferredMood;
  const lower = String(lastMessage || '').toLowerCase();

  if (!lower) {
    if (effectiveMood === 'hyped') return ['Aaj kya plan hai? 🔥', 'Lets catch up! 🚀', 'Batao kya chal rha hai!'];
    if (effectiveMood === 'chill') return ['Hey! Sab chill? ☕', 'Kya haal hai aaj?', 'Free ho toh baat karein?'];
    return ['Hey! 👋', 'How is it going?', 'Sounds good!'];
  }

  if (lower.includes('call') || lower.includes('meet') || lower.includes('time')) {
    return ['Haan abhi 5 min mein call karein? 📞', 'Works for me! Ready hoon 👍', 'Thodi der mein ping karta hoon'];
  }
  if (lower.includes('?')) {
    return effectiveMood === 'funny'
      ? ['Haha pakka! 😂', 'Bilkul sahi pakde ho 😄', 'Batata hoon abhi ruko!']
      : ['Haan, definitely! 👍', 'Let me check and tell you.', 'Good question — tumhara kya khayal hai?'];
  }
  if (lower.includes('hi') || lower.includes('hello') || lower.includes('hey') || lower.includes('kaise')) {
    return ['Hey! Sab badhiya, tum batao? 👋', 'Mast chal raha hai! Tum sunao?', 'Great to hear from you! ✨'];
  }
  if (effectiveMood === 'chill') {
    return ['Sounds super chill ✨', 'Love that vibe ☕', 'Sahi hai yaar, relax karo!'];
  }
  return ['Love that! 🔥', 'Bilkul agree karta hoon 🙌', 'Quick call pe aayein? 📞'];
}

function getCreatorDataAnalysis(userId) {
  const posts = db.prepare('SELECT * FROM posts WHERE user_id = ? ORDER BY created_at DESC').all(userId);
  const postMap = new Map(posts.map((p) => [p.id, p]));
  const postIds = posts.map((p) => p.id);

  const hourly = Array.from({ length: 24 }, (_, hour) => ({
    hour,
    label: `${String(hour).padStart(2, '0')}:00`,
    signals: 0,
    engagement: 0,
    dwellMsSum: 0,
    dwellCount: 0
  }));

  const formatStats = {
    post: { count: 0, engagement: 0, dwellMsSum: 0, dwellCount: 0, skips: 0, completions: 0, views: 0 },
    fragment: { count: 0, engagement: 0, dwellMsSum: 0, dwellCount: 0, skips: 0, completions: 0, views: 0 },
    vibe: { count: 0, engagement: 0, dwellMsSum: 0, dwellCount: 0, skips: 0, completions: 0, views: 0 }
  };

  const moodStats = {};
  for (const m of ALL_MOODS) {
    moodStats[m] = { mood: m, posts: 0, engagement: 0, dwellMsSum: 0, dwellCount: 0 };
  }

  for (const p of posts) {
    const cat = formatStats[p.category] ? p.category : 'post';
    const meta = getOrCreatePostMeta(p);
    const reactions = db.prepare('SELECT COUNT(*) AS c FROM post_reactions WHERE post_id = ?').get(p.id).c;
    const comments = db.prepare('SELECT COUNT(*) AS c FROM comments WHERE post_id = ?').get(p.id).c;
    const shares = p.shares_count || 0;
    const eng = reactions + comments + shares;

    formatStats[cat].count += 1;
    formatStats[cat].engagement += eng;

    if (moodStats[meta.mood]) {
      moodStats[meta.mood].posts += 1;
      moodStats[meta.mood].engagement += eng;
    }

    const pHour = new Date(p.created_at).getHours();
    hourly[pHour].engagement += eng;
  }

  if (postIds.length > 0) {
    const placeholders = postIds.map(() => '?').join(',');
    const telemetryRows = db.prepare(`
      SELECT * FROM user_telemetry_events
      WHERE entity_id IN (${placeholders})
      ORDER BY created_at DESC
      LIMIT 1000
    `).all(...postIds);

    for (const evt of telemetryRows) {
      const p = postMap.get(evt.entity_id);
      if (!p) continue;
      const cat = formatStats[p.category] ? p.category : 'post';
      const meta = getOrCreatePostMeta(p);
      const h = new Date(evt.created_at).getHours();

      hourly[h].signals += 1;
      if (evt.dwell_ms > 0) {
        hourly[h].dwellMsSum += evt.dwell_ms;
        hourly[h].dwellCount += 1;
        formatStats[cat].dwellMsSum += evt.dwell_ms;
        formatStats[cat].dwellCount += 1;
        if (moodStats[meta.mood]) {
          moodStats[meta.mood].dwellMsSum += evt.dwell_ms;
          moodStats[meta.mood].dwellCount += 1;
        }
      }

      if (['dwell', 'vibe_watch', 'view', 'skip', 'fast_swipe', 'vibe_replay'].includes(evt.event_type)) {
        formatStats[cat].views += 1;
      }
      if (evt.event_type === 'skip' || evt.event_type === 'fast_swipe' || (evt.dwell_ms > 0 && evt.dwell_ms < 1300)) {
        formatStats[cat].skips += 1;
      }
      if ((evt.event_type === 'vibe_watch' && evt.watch_pct >= 80) || evt.event_type === 'vibe_replay' || evt.dwell_ms >= 5000) {
        formatStats[cat].completions += 1;
      }
    }
  }

  const hourlyActivity = hourly.map((h) => ({
    hour: h.hour,
    label: h.label,
    score: h.engagement * 2 + h.signals,
    avgDwellMs: h.dwellCount > 0 ? Math.round(h.dwellMsSum / h.dwellCount) : 0
  }));

  const bestHourObj = [...hourlyActivity].sort((a, b) => b.score - a.score)[0] || { label: '20:00', score: 0 };

  const formatBreakdown = Object.entries(formatStats).map(([format, st]) => ({
    format,
    posts: st.count,
    engagement: st.engagement,
    avgDwellMs: st.dwellCount > 0 ? Math.round(st.dwellMsSum / st.dwellCount) : 0,
    completionRate: st.views > 0 ? Math.round((st.completions / st.views) * 100) : 0,
    skipRate: st.views > 0 ? Math.round((st.skips / st.views) * 100) : 0
  }));

  const bestFormatObj = [...formatBreakdown].sort((a, b) => (b.engagement + b.completionRate) - (a.engagement + a.completionRate))[0] || { format: 'post' };

  const moodBreakdown = Object.values(moodStats)
    .map((m) => ({
      mood: m.mood,
      posts: m.posts,
      engagement: m.engagement,
      avgDwellMs: m.dwellCount > 0 ? Math.round(m.dwellMsSum / m.dwellCount) : 0
    }))
    .sort((a, b) => b.engagement - a.engagement);

  const bestMoodObj = moodBreakdown[0] || { mood: 'chill' };
  const hasData = posts.length > 0 && hourlyActivity.some((h) => h.score > 0);

  return {
    hasData,
    hourlyActivity,
    formatBreakdown,
    moodBreakdown,
    aiCoach: hasData
      ? {
          bestHour: bestHourObj.label,
          bestFormat: bestFormatObj.format,
          bestMood: bestMoodObj.mood,
          recommendation: `Your audience peaks around ${bestHourObj.label}. Posting a "${bestMoodObj.mood}" ${bestFormatObj.format} is predicted to maximize dwell time & completion.`
        }
      : null
  };
}

function evaluateRankerOffline(userId) {
  const rows = db.prepare(`
    SELECT event_type, entity_id, dwell_ms, watch_pct
    FROM user_telemetry_events
    WHERE user_id = ? AND entity_id != ''
    ORDER BY created_at DESC
    LIMIT 200
  `).all(userId);

  const labelMap = new Map();
  for (const r of rows) {
    const isPos =
      ['vibe_replay', 'share', 'dm_share', 'save', 'comment', 'reaction', 'video_unmute', 'image_zoom'].includes(r.event_type) ||
      (r.event_type === 'dwell' && r.dwell_ms >= 3500) ||
      (r.event_type === 'vibe_watch' && r.watch_pct >= 65);
    const isNeg =
      ['fast_swipe', 'skip', 'not_interested', 'comment_hesitation'].includes(r.event_type) ||
      (r.event_type === 'dwell' && r.dwell_ms > 0 && r.dwell_ms < 1300);
    if (!labelMap.has(r.entity_id) && (isPos || isNeg)) {
      labelMap.set(r.entity_id, isPos ? 1 : 0);
    }
  }

  const candidateIds = [...labelMap.keys()];
  if (candidateIds.length < 2) {
    return { evaluatedItems: candidateIds.length, ndcg10: null, baselineNdcg10: null, pairwiseAuc: null, note: 'Need at least 2 labeled interactions for offline replay' };
  }

  const placeholders = candidateIds.map(() => '?').join(',');
  const rawPosts = db.prepare(`SELECT * FROM posts WHERE id IN (${placeholders})`).all(...candidateIds);
  if (rawPosts.length < 2) {
    return { evaluatedItems: rawPosts.length, ndcg10: null, baselineNdcg10: null, pairwiseAuc: null };
  }

  const mlRanked = rankPostsForUser(userId, rawPosts).posts;
  const baselineRanked = [...rawPosts].sort((a, b) => b.created_at - a.created_at);

  const computeNdcg10 = (list) => {
    const top = list.slice(0, 10);
    let dcg = 0;
    const rels = top.map((p) => labelMap.get(p.id) || 0);
    for (let i = 0; i < rels.length; i++) {
      dcg += rels[i] / Math.log2(i + 2);
    }
    const ideal = [...rels].sort((a, b) => b - a);
    let idcg = 0;
    for (let i = 0; i < ideal.length; i++) {
      idcg += ideal[i] / Math.log2(i + 2);
    }
    return idcg > 0 ? Number((dcg / idcg).toFixed(4)) : 0;
  };

  // Pairwise AUC across ML ranked order
  let posPairs = 0;
  let concordant = 0;
  for (let i = 0; i < mlRanked.length; i++) {
    for (let j = i + 1; j < mlRanked.length; j++) {
      const li = labelMap.get(mlRanked[i].id) || 0;
      const lj = labelMap.get(mlRanked[j].id) || 0;
      if (li !== lj) {
        posPairs += 1;
        if (li > lj) concordant += 1;
      }
    }
  }

  return {
    evaluatedItems: rawPosts.length,
    ndcg10: computeNdcg10(mlRanked),
    baselineNdcg10: computeNdcg10(baselineRanked),
    pairwiseAuc: posPairs > 0 ? Number((concordant / posPairs).toFixed(4)) : null
  };
}

module.exports = {
  ALL_MOODS,
  classifyContent,
  getOrCreatePostMeta,
  getOrCreateUserMlProfile,
  ingestTelemetryBatch,
  formatProfileSummary,
  rankPostsForUser,
  rankUsersForExplore,
  rankNotifications,
  rankGroupsForUser,
  rankLiveStreamsForUser,
  getSmartRepliesForUser,
  getCreatorDataAnalysis,
  getAbExperimentMetrics,
  enrichPostMultimodalAsync,
  trainUserActionWeights,
  evaluateRankerOffline,
  computeDenseEmbedding,
  cosineSim
};
