const fs = require('node:fs');
const path = require('node:path');
const webpush = require('web-push');
const db = require('../db');

const VAPID_FILE = path.join(__dirname, '..', 'data', 'vapid_keys.json');

let vapidKeys = null;
function ensureVapidKeys() {
  if (vapidKeys) return vapidKeys;
  if (process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY) {
    vapidKeys = {
      publicKey: process.env.VAPID_PUBLIC_KEY.trim(),
      privateKey: process.env.VAPID_PRIVATE_KEY.trim()
    };
  } else {
    try {
      if (fs.existsSync(VAPID_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(VAPID_FILE, 'utf8'));
        if (parsed?.publicKey && parsed?.privateKey) {
          vapidKeys = parsed;
        }
      }
    } catch {}
    if (!vapidKeys) {
      vapidKeys = webpush.generateVAPIDKeys();
      try {
        fs.mkdirSync(path.dirname(VAPID_FILE), { recursive: true });
        fs.writeFileSync(VAPID_FILE, JSON.stringify(vapidKeys, null, 2));
      } catch {}
    }
  }
  webpush.setVapidDetails(
    process.env.VAPID_SUBJECT || 'mailto:support@kineticcodelabs.in',
    vapidKeys.publicKey,
    vapidKeys.privateKey
  );
  return vapidKeys;
}

function getVapidPublicKey() {
  return ensureVapidKeys().publicKey;
}

async function sendCallPushToUser(userId, payload) {
  ensureVapidKeys();
  const subs = db
    .prepare('SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?')
    .all(userId);
  if (!subs.length) return { sent: 0 };

  const body = JSON.stringify(payload);
  let sent = 0;
  await Promise.allSettled(
    subs.map(async (s) => {
      try {
        await webpush.sendNotification(
          {
            endpoint: s.endpoint,
            keys: { p256dh: s.p256dh, auth: s.auth }
          },
          body,
          { TTL: 45, urgency: 'high' }
        );
        sent += 1;
      } catch (err) {
        if (err?.statusCode === 404 || err?.statusCode === 410) {
          db.prepare('DELETE FROM push_subscriptions WHERE id = ?').run(s.id);
        }
      }
    })
  );
  return { sent };
}

module.exports = {
  getVapidPublicKey,
  sendCallPushToUser
};
