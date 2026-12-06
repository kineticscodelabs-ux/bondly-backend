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

const ALL_MOODS = ['chill', 'hyped', 'funny', 'deep', 'focus', 'inspire'];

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
  const lower = String(text || '').toLowerCase();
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

  // Category & punctuation priors
  if (category === 'vibe') moodHits.hyped += 0.6;
  if (category === 'fragment') moodHits.deep += 0.5;
  if ((lower.match(/!/g) || []).length >= 2) moodHits.hyped += 0.8;
  if (lower.includes('?')) moodHits.deep += 0.3;

  let bestMood = category === 'vibe' ? 'hyped' : category === 'fragment' ? 'deep' : 'chill';
  let bestMoodVal = 0;
  for (const [m, val] of Object.entries(moodHits)) {
    if (val > bestMoodVal) {
      bestMoodVal = val;
      bestMood = m;
    }
  }

  const exclCount = (lower.match(/!/g) || []).length;
  let energyScore = 0.45;
  if (bestMood === 'hyped' || bestMood === 'funny') energyScore += 0.3;
  if (bestMood === 'chill' || bestMood === 'deep') energyScore -= 0.15;
  if (category === 'vibe') energyScore += 0.15;
  energyScore = Math.max(0.1, Math.min(0.98, Number((energyScore + Math.min(0.15, exclCount * 0.04)).toFixed(2))));

  return { topics, mood: bestMood, energyScore };
}

function getOrCreatePostMeta(post) {
  if (!post || !post.id) return { topics: ['general'], mood: 'chill', energyScore: 0.5 };
  const existing = db.prepare('SELECT * FROM post_ml_metadata WHERE post_id = ?').get(post.id);
  if (existing) {
    return {
      topics: safeParseJson(existing.topics_json, ['general']),
      mood: existing.mood || 'chill',
      energyScore: Number(existing.energy_score || 0.5)
    };
  }
  const computed = classifyContent(post.content || '', post.category || 'post');
  try {
    db.prepare(`
      INSERT OR REPLACE INTO post_ml_metadata (post_id, topics_json, mood, energy_score, computed_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(post.id, JSON.stringify(computed.topics), computed.mood, computed.energyScore, Date.now());
  } catch {
    // Ignore if post doesn't exist in posts table yet
  }
  return computed;
}

function getTimeOfDayMoodPrior() {
  const hour = new Date().getHours();
  if (hour >= 5 && hour < 11) return 'focus';
  if (hour >= 11 && hour < 17) return 'inspire';
  if (hour >= 17 && hour < 21) return 'hyped';
  return 'chill'; // 21..4 late night
}

function getOrCreateUserMlProfile(userId) {
  let row = db.prepare('SELECT * FROM user_ml_profiles WHERE user_id = ?').get(userId);
  const now = Date.now();
  if (!row) {
    // Bootstrap soft priors from user bio & followed creators' posts
    const user = db.prepare('SELECT bio FROM users WHERE id = ?').get(userId);
    const bioClass = classifyContent(user?.bio || '', 'post');
    const initialTopics = {};
    for (const t of bioClass.topics) {
      if (t !== 'general') initialTopics[t] = 1.5;
    }
    const defaultMoodScores = { chill: 1, hyped: 1, funny: 1, deep: 1, focus: 1, inspire: 1 };
    const priorMood = getTimeOfDayMoodPrior();
    defaultMoodScores[priorMood] += 0.8;

    db.prepare(`
      INSERT OR IGNORE INTO user_ml_profiles (
        user_id, topic_weights_json, creator_weights_json, mood_scores_json,
        suppressed_topics_json, active_mood, inferred_mood, dopamine_mode,
        avg_dwell_ms, avg_scroll_velocity, skip_rate, total_signals,
        personalization_enabled, last_learned_at, updated_at
      ) VALUES (?, ?, '{}', ?, '{}', 'auto', ?, 'balanced', 0, 0, 0, 0, 1, ?, ?)
    `).run(
      userId,
      JSON.stringify(initialTopics),
      JSON.stringify(defaultMoodScores),
      priorMood,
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
    lastLearnedAt: Number(row.last_learned_at || now),
    updatedAt: Number(row.updated_at || now)
  };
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

function getSignalDelta(evt) {
  const type = evt.event_type;
  const dwellMs = Number(evt.dwell_ms || 0);
  const watchPct = Number(evt.watch_pct || 0);

  switch (type) {
    case 'vibe_replay':
      return 4.5;
    case 'share':
      return 4.0;
    case 'save':
      return 3.5;
    case 'comment':
      return 3.2;
    case 'reaction':
      return 2.5;
    case 'vibe_watch':
      if (watchPct >= 80) return 3.2;
      if (watchPct >= 45) return 1.6;
      if (watchPct < 15 && dwellMs > 0 && dwellMs < 2000) return -1.1;
      return 0.5;
    case 'dwell':
      if (dwellMs >= 8000) return 2.4;
      if (dwellMs >= 3500) return 1.4;
      if (dwellMs > 0 && dwellMs < 1300) return -0.9;
      return 0.3;
    case 'skip':
      return -1.2;
    case 'not_interested':
      return -5.5;
    case 'search':
      return 2.0;
    case 'profile_visit':
      return 1.2;
    case 'group_join':
    case 'room_join':
      return 2.6;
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

  let topicWeights = applyDecay(profile.topicWeights, decay);
  let creatorWeights = applyDecay(profile.creatorWeights, decay);
  let suppressedTopics = applyDecay(profile.suppressedTopics, Math.pow(0.96, Math.min(72, hoursSinceLast)));
  const moodScores = { ...profile.moodScores };
  for (const m of ALL_MOODS) {
    moodScores[m] = Math.max(0.2, Number(((moodScores[m] || 1) * Math.pow(0.97, Math.min(24, hoursSinceLast))).toFixed(4)));
  }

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

  for (const raw of events.slice(0, 40)) {
    const eventType = String(raw.event_type || 'view').slice(0, 32);
    const entityType = String(raw.entity_type || 'post').slice(0, 24);
    const entityId = String(raw.entity_id || '').slice(0, 80);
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
    if (eventType === 'skip' || (eventType === 'dwell' && dwellMs > 0 && dwellMs < 1300)) {
      skipCount += 1;
      viewLikeCount += 1;
    } else if (['dwell', 'vibe_watch', 'reaction', 'comment', 'share', 'vibe_replay'].includes(eventType)) {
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
        suppressedTopics[t] = Number(((suppressedTopics[t] || 0) + 3.0).toFixed(3));
        topicWeights[t] = Number(((topicWeights[t] || 0) - 2.5).toFixed(3));
      } else {
        topicWeights[t] = Number(Math.max(-5, Math.min(35, (topicWeights[t] || 0) + delta)).toFixed(3));
      }
    }

    if (creatorId && creatorId !== userId) {
      const cDelta = eventType === 'not_interested' ? -4.0 : delta * 0.7;
      creatorWeights[creatorId] = Number(Math.max(-10, Math.min(35, (creatorWeights[creatorId] || 0) + cDelta)).toFixed(3));
    }

    if (postMood && ALL_MOODS.includes(postMood) && delta > 0) {
      moodScores[postMood] = Number(Math.min(30, (moodScores[postMood] || 1) + delta * 0.45).toFixed(3));
    }
    if (moodContext && ALL_MOODS.includes(moodContext)) {
      moodScores[moodContext] = Number(Math.min(30, (moodScores[moodContext] || 1) + 0.35).toFixed(3));
    }
  }

  // Rolling averages
  const nextAvgDwell = dwellCount > 0
    ? Math.round(profile.avgDwellMs * 0.7 + (dwellSum / dwellCount) * 0.3)
    : profile.avgDwellMs;
  const nextAvgVel = velCount > 0
    ? Math.round(profile.avgScrollVelocity * 0.7 + (velSum / velCount) * 0.3)
    : profile.avgScrollVelocity;
  const batchSkipRate = viewLikeCount > 0 ? skipCount / viewLikeCount : profile.skipRate;
  const nextSkipRate = Number((profile.skipRate * 0.7 + batchSkipRate * 0.3).toFixed(3));

  // Real-time mood inference combining time prior + moodScores + scroll velocity
  const timePrior = getTimeOfDayMoodPrior();
  const moodCandidates = { ...moodScores };
  moodCandidates[timePrior] = (moodCandidates[timePrior] || 1) + 0.7;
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
    now,
    now,
    userId
  );

  const updated = getOrCreateUserMlProfile(userId);
  if (io) {
    io.to(`user:${userId}`).emit('ml:profile_updated', formatProfileSummary(updated));
  }
  return updated;
}

function formatProfileSummary(profile) {
  const topTopics = Object.entries(profile.topicWeights || {})
    .filter(([, w]) => w > 0.2)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 6)
    .map(([topic, weight]) => ({ topic, weight: Number(weight.toFixed(2)) }));

  const effectiveMood = profile.activeMood !== 'auto' ? profile.activeMood : profile.inferredMood;
  const doomScrollDetected = profile.skipRate > 0.55 || profile.avgScrollVelocity > 1700;

  return {
    activeMood: profile.activeMood,
    inferredMood: profile.inferredMood,
    effectiveMood,
    dopamineMode: profile.dopamineMode,
    personalizationEnabled: profile.personalizationEnabled,
    topTopics,
    moodScores: profile.moodScores,
    avgDwellMs: Math.round(profile.avgDwellMs),
    avgScrollVelocity: Math.round(profile.avgScrollVelocity),
    skipRate: profile.skipRate,
    totalSignals: profile.totalSignals,
    doomScrollDetected,
    lastLearnedAt: profile.lastLearnedAt
  };
}

function rankPostsForUser(userId, posts, options = {}) {
  const profile = getOrCreateUserMlProfile(userId);
  const requestedMood = options.mood && ALL_MOODS.includes(options.mood) ? options.mood : null;
  const effectiveMood = requestedMood || (profile.activeMood !== 'auto' ? profile.activeMood : profile.inferredMood);
  const dopamineMode = profile.dopamineMode || 'balanced';
  const doomScrollActive = profile.skipRate > 0.55 || profile.avgScrollVelocity > 1700;

  const cfSet = new Set(
    db.prepare(`SELECT target_id FROM user_relations WHERE user_id = ? AND type = 'close_friend'`).all(userId).map((r) => r.target_id)
  );
  const followSet = new Set(
    db.prepare('SELECT following_id FROM follows WHERE follower_id = ?').all(userId).map((r) => r.following_id)
  );

  const now = Date.now();
  const scored = posts.map((post, idx) => {
    const meta = getOrCreatePostMeta(post);
    const ageHours = Math.max(0.2, (now - Number(post.created_at || now)) / 3600000);

    // 1. Topic affinity
    let topicAffinity = 0;
    let bestTopic = meta.topics[0] || 'general';
    let bestTopicW = 0;
    let suppressedPenalty = 0;

    for (const t of meta.topics) {
      const w = Number(profile.topicWeights[t] || 0);
      topicAffinity += w;
      if (w > bestTopicW) {
        bestTopicW = w;
        bestTopic = t;
      }
      suppressedPenalty += Number(profile.suppressedTopics[t] || 0) * 3.5;
    }

    // 2. Creator affinity & social closeness
    const isCf = cfSet.has(post.user_id);
    const isFollowing = followSet.has(post.user_id);
    const creatorAffinity = Number(profile.creatorWeights[post.user_id] || 0) + (isCf ? 5.5 : isFollowing ? 2.2 : 0);

    // 3. Mood match
    const moodMatched = meta.mood === effectiveMood;
    const moodBoost = moodMatched ? 6.0 : (profile.moodScores[meta.mood] || 1) * 0.6;

    // 4. Dopamine pacing & Healthy Dopamine Guard
    let dopamineBoost = 0;
    let doomScrollGuard = false;
    if (dopamineMode === 'high_energy') {
      dopamineBoost = meta.energyScore * 4.5 + (post.category === 'vibe' ? 2.5 : 0);
    } else if (dopamineMode === 'calm_focus') {
      dopamineBoost = (1 - meta.energyScore) * 4.0 + (post.category === 'fragment' ? 2.0 : 0) + (isCf ? 3.0 : 0);
    } else {
      // balanced
      if (doomScrollActive && (isCf || meta.mood === 'inspire' || meta.mood === 'chill')) {
        dopamineBoost = 4.2;
        doomScrollGuard = true;
      } else {
        dopamineBoost = meta.energyScore * 1.8;
      }
    }

    // 5. Time-decayed engagement velocity
    const rawEng = (post.totalReactions || 0) * 2 + (post.totalComments || 0) * 3 + (post.shares_count || 0) * 4;
    const velocity = rawEng / Math.pow(ageHours + 2, 1.15);

    // 6. Exploration (Bandit): ~18% of items get discovery boost if user has low signal on that topic
    const isExploration = bestTopicW < 0.5 && (idx % 5 === 2);
    const explorationBoost = isExploration ? 3.8 : 0;

    const totalScore = profile.personalizationEnabled
      ? topicAffinity * 1.6 + creatorAffinity * 1.3 + moodBoost + dopamineBoost + velocity * 1.4 + explorationBoost - suppressedPenalty
      : velocity * 1.5 + (isCf ? 4 : isFollowing ? 2 : 0);

    // Human-readable percentage (64..99)
    const matchPct = Math.max(64, Math.min(99, Math.round(68 + Math.tanh(totalScore / 14) * 31)));

    let reason = `${matchPct}% Match`;
    if (doomScrollGuard) {
      reason = `${matchPct}% Match · Mindful Mix (${isCf ? 'Close Friend' : meta.mood})`;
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
      mlMeta: {
        matchScore: matchPct,
        reason,
        mood: meta.mood,
        topics: meta.topics,
        energyScore: meta.energyScore,
        isExploration,
        doomScrollGuard
      }
    };
  });

  scored.sort((a, b) => b._mlScore - a._mlScore || (b.created_at - a.created_at));
  return {
    posts: scored.map(({ _mlScore, ...rest }) => rest),
    effectiveMood,
    dopamineMode,
    doomScrollActive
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

    // Mutuals
    const theirFollowers = db.prepare('SELECT follower_id FROM follows WHERE following_id = ?').all(u.id).map((r) => r.follower_id);
    const mutualCount = theirFollowers.filter((fid) => myFollowing.has(fid)).length;

    const theirCity = (u.location || '').split(',')[0].trim().toLowerCase();
    const sameCity = !!(myCity && theirCity && myCity === theirCity);

    const raw = overlapScore * 2.2 + mutualCount * 2.5 + (sameCity ? 3.0 : 0) + (profile.creatorWeights[u.id] || 0);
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

  const ranked = notifications.map((n) => {
    const isCf = cfSet.has(n.actor_id);
    const creatorW = Number(profile.creatorWeights[n.actor_id] || 0);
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
      : 'Activity Digest';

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

  // Hourly 24 buckets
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

      if (['dwell', 'vibe_watch', 'view', 'skip', 'vibe_replay'].includes(evt.event_type)) {
        formatStats[cat].views += 1;
      }
      if (evt.event_type === 'skip' || (evt.dwell_ms > 0 && evt.dwell_ms < 1300)) {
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

  return {
    hourlyActivity,
    formatBreakdown,
    moodBreakdown,
    aiCoach: {
      bestHour: bestHourObj.label,
      bestFormat: bestFormatObj.format,
      bestMood: bestMoodObj.mood,
      recommendation: `Your audience peaks around ${bestHourObj.label}. Posting a "${bestMoodObj.mood}" ${bestFormatObj.format} is predicted to maximize dwell time & completion.`
    }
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
  getCreatorDataAnalysis
};
