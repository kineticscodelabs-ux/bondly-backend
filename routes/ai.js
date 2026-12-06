const express = require('express');
const { authMiddleware } = require('../middleware/auth');

const router = express.Router();

const TOXIC_PATTERNS = [
  /\b(kill yourself|kys|hate speech|terrorist|scam link|free bitcoin|phishing)\b/i
];

function analyzeTextSafety(text) {
  const clean = String(text || '').trim();
  const reasons = [];
  for (const rx of TOXIC_PATTERNS) {
    if (rx.test(clean)) {
      reasons.push('Potentially harmful or spam content detected');
    }
  }
  const urlCount = (clean.match(/https?:\/\//gi) || []).length;
  if (urlCount >= 4) {
    reasons.push('Excessive links (possible spam)');
  }
  return {
    safe: reasons.length === 0,
    score: reasons.length === 0 ? 0.98 : 0.25,
    reasons
  };
}

async function callGeminiIfAvailable(prompt) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${key}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }]
        })
      }
    );
    const data = await res.json();
    return data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || null;
  } catch {
    return null;
  }
}

router.post('/moderate', authMiddleware, (req, res) => {
  const { text } = req.body;
  res.json(analyzeTextSafety(text));
});

router.post('/caption', authMiddleware, async (req, res) => {
  const topic = (req.body.topic || '').trim() || 'daily life and good vibes';
  const kind = req.body.kind || 'post';

  const aiText = await callGeminiIfAvailable(
    `Write 1 short, engaging social media ${kind} caption (max 25 words) with 3 relevant hashtags about: "${topic}". Return only the caption.`
  );

  if (aiText) {
    return res.json({ caption: aiText, source: 'gemini' });
  }

  const templates = {
    vibe: `Catching the moment in motion ✨ ${topic} — what do you think? #BondlyVibes #Trending #RealConnections`,
    fragment: `Quick thought: ${topic}. Sometimes the simplest moments hit the hardest. 💭 #BondlyFragments #Thoughts`,
    post: `Sharing a fresh moment around ${topic} 🚀 Built for real people & real connections. #Bondly #Community #Life`
  };
  res.json({ caption: templates[kind] || templates.post, source: 'copilot' });
});

router.post('/smart-replies', authMiddleware, async (req, res) => {
  const lastMessage = (req.body.message || '').trim();
  if (!lastMessage) {
    return res.json({ replies: ['Hey! 👋', 'How is it going?', 'Sounds good!'] });
  }

  const aiText = await callGeminiIfAvailable(
    `Given this chat message: "${lastMessage}", suggest exactly 3 short natural replies separated by | (pipe). Keep each under 8 words.`
  );
  if (aiText && aiText.includes('|')) {
    const replies = aiText.split('|').map((s) => s.trim()).filter(Boolean).slice(0, 3);
    if (replies.length > 0) return res.json({ replies, source: 'gemini' });
  }

  const lower = lastMessage.toLowerCase();
  if (lower.includes('?')) {
    return res.json({
      replies: ['Yes, definitely! 👍', 'Let me check and tell you.', 'Good question — what do you think?'],
      source: 'copilot'
    });
  }
  if (lower.includes('hi') || lower.includes('hello') || lower.includes('hey')) {
    return res.json({
      replies: ['Hey! How are you? 👋', 'Great to hear from you!', 'What’s up?'],
      source: 'copilot'
    });
  }
  res.json({
    replies: ['Love that! 🔥', 'Totally agree with you.', 'Let’s hop on a quick call! 📞'],
    source: 'copilot'
  });
});

module.exports = { router, analyzeTextSafety };
