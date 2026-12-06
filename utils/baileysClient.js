const path = require('node:path');
const fs = require('node:fs');
const QRCode = require('qrcode');
const { syncBaileysAuthToPg, clearBaileysAuthFromPg } = require('./pgSync');

const AUTH_DIR = path.join(__dirname, '..', 'data', 'baileys_auth');
let authSyncTimer = null;
function scheduleAuthSync() {
  clearTimeout(authSyncTimer);
  authSyncTimer = setTimeout(() => {
    syncBaileysAuthToPg(AUTH_DIR).catch(() => {});
  }, 1500);
}

const silentLogger = {
  level: 'silent',
  trace: () => {},
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
  child() {
    return this;
  }
};

let sock = null;
let status = 'disconnected'; // 'disconnected' | 'connecting' | 'qr_ready' | 'connected'
let latestQrDataUrl = null;
let connectingPromise = null;
let lastError = null;
let lastDisconnectCode = null;
let lastDisconnectReason = null;
let lastDisconnectAt = null;
let lastConnectedAt = null;
let reconnectAttempts = 0;

function describeDisconnectCode(code, fallbackMsg) {
  const map = {
    401: 'Logged out from WhatsApp Linked Devices (re-scan QR required)',
    403: 'WhatsApp rejected session (403 Forbidden)',
    408: 'Connection timed out',
    428: 'Connection closed by WhatsApp server',
    440: 'Session replaced by another connection/instance',
    500: 'WhatsApp internal server error',
    515: 'Stream restart required'
  };
  return map[code] || fallbackMsg || 'Connection closed';
}

function getBaileysDiagnostics() {
  const hasAuthCreds = fs.existsSync(path.join(AUTH_DIR, 'creds.json'));
  return {
    status,
    connected: status === 'connected' && sock !== null,
    qrReady: status === 'qr_ready',
    hasAuthCreds,
    lastConnectedAt,
    lastDisconnectCode,
    lastDisconnectReason,
    lastDisconnectAt,
    lastError,
    reconnectAttempts
  };
}

function getBaileysStatus() {
  return {
    ...getBaileysDiagnostics(),
    qrDataUrl: status === 'qr_ready' ? latestQrDataUrl : null
  };
}

function isBaileysConnected() {
  return status === 'connected' && sock !== null;
}

async function connectBaileys() {
  if (sock && (status === 'connected' || status === 'connecting' || status === 'qr_ready')) {
    return getBaileysStatus();
  }
  if (connectingPromise) return connectingPromise;

  connectingPromise = (async () => {
    try {
      if (!fs.existsSync(AUTH_DIR)) {
        fs.mkdirSync(AUTH_DIR, { recursive: true });
      }

      const baileys = await import('@whiskeysockets/baileys');
      const mod = baileys.useMultiFileAuthState ? baileys : (baileys.default || baileys);
      const makeWASocket =
        typeof baileys.makeWASocket === 'function'
          ? baileys.makeWASocket
          : typeof mod.makeWASocket === 'function'
          ? mod.makeWASocket
          : typeof baileys.default === 'function'
          ? baileys.default
          : mod.default;
      const {
        useMultiFileAuthState,
        DisconnectReason,
        fetchLatestBaileysVersion,
        fetchLatestWaWebVersion,
        Browsers
      } = mod;

      if (typeof makeWASocket !== 'function') {
        throw new Error('Could not resolve makeWASocket from @whiskeysockets/baileys');
      }

      const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
      let version = [2, 3000, 1020608463];
      try {
        if (typeof fetchLatestWaWebVersion === 'function') {
          const waRes = await fetchLatestWaWebVersion({});
          if (Array.isArray(waRes?.version) && waRes.version.length === 3) {
            version = waRes.version;
          }
        } else if (typeof fetchLatestBaileysVersion === 'function') {
          const bRes = await fetchLatestBaileysVersion();
          if (Array.isArray(bRes?.version) && bRes.version.length === 3) {
            version = bRes.version;
          }
        }
      } catch {}

      status = 'connecting';
      latestQrDataUrl = null;

      sock = makeWASocket({
        version,
        auth: state,
        logger: silentLogger,
        browser: Browsers ? Browsers.macOS('Chrome') : ['Mac OS', 'Chrome', '14.4.1'],
        connectTimeoutMs: 60000,
        syncFullHistory: false,
        markOnlineOnConnect: false
      });

      sock.ev.on('creds.update', async () => {
        await saveCreds();
        scheduleAuthSync();
      });

      // Cross-App Bridge: allow linked WhatsApp users to post !fragment or !story
      sock.ev.on('messages.upsert', async ({ messages }) => {
        try {
          const db = require('../db');
          const { v4: uuidv4 } = require('uuid');
          for (const m of messages || []) {
            if (m.key?.fromMe || !m.message) continue;
            const txt = (
              m.message.conversation ||
              m.message.extendedTextMessage?.text ||
              ''
            ).trim();
            if (!txt.startsWith('!fragment ') && !txt.startsWith('!story ')) continue;

            const jid = m.key.remoteJid || '';
            const phoneDigits = jid.split('@')[0].replace(/[^\d]/g, '');
            if (!phoneDigits) continue;
            const user = db.prepare('SELECT id FROM users WHERE REPLACE(phone, \'+\', \'\') = ?').get(phoneDigits);
            if (!user) continue;

            const now = Date.now();
            if (txt.startsWith('!fragment ')) {
              const content = txt.slice(10).trim();
              if (content) {
                db.prepare(`
                  INSERT INTO posts (id, user_id, content, media_url, media_type, category, shares_count, created_at, updated_at)
                  VALUES (?, ?, ?, '', '', 'fragment', 0, ?, ?)
                `).run(uuidv4(), user.id, content, now, now);
                await sock.sendMessage(jid, { text: 'Published as a Fragment on Bondly!' }).catch(() => {});
              }
            } else if (txt.startsWith('!story ')) {
              const content = txt.slice(7).trim();
              if (content) {
                db.prepare(`
                  INSERT INTO stories (id, user_id, media_url, media_type, text_content, bg_color, created_at, expires_at)
                  VALUES (?, ?, '', 'text', ?, 'linear-gradient(135deg, #6366f1, #ec4899)', ?, ?)
                `).run(uuidv4(), user.id, content, now, now + 86400000);
                await sock.sendMessage(jid, { text: 'Published as a 24h Story on Bondly!' }).catch(() => {});
              }
            }
          }
        } catch {}
      });

      sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;
        if (qr) {
          status = 'qr_ready';
          latestQrDataUrl = await QRCode.toDataURL(qr).catch(() => null);
          console.log('[Baileys] QR ready — scan from WhatsApp Linked Devices via /api/auth/whatsapp/baileys/status');
        }
        if (connection === 'open') {
          status = 'connected';
          latestQrDataUrl = null;
          lastError = null;
          lastDisconnectCode = null;
          lastDisconnectReason = null;
          reconnectAttempts = 0;
          lastConnectedAt = new Date().toISOString();
          scheduleAuthSync();
          console.log('[Baileys] WhatsApp connected!');
        } else if (connection === 'close') {
          const code = lastDisconnect?.error?.output?.statusCode ?? null;
          const rawMsg =
            lastDisconnect?.error?.message ||
            lastDisconnect?.error?.output?.payload?.message ||
            '';
          const loggedOut = code === DisconnectReason.loggedOut;
          const restartRequired = code === DisconnectReason.restartRequired || code === 515;
          lastDisconnectCode = code;
          lastDisconnectReason = describeDisconnectCode(code, rawMsg);
          lastDisconnectAt = new Date().toISOString();
          reconnectAttempts += 1;
          sock = null;
          latestQrDataUrl = null;
          status = 'disconnected';
          if (loggedOut) {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true });
            clearBaileysAuthFromPg();
            console.log('[Baileys] Session logged out and cleared.');
          } else {
            const hasCreds = fs.existsSync(path.join(AUTH_DIR, 'creds.json'));
            if (!hasCreds && reconnectAttempts >= 5) {
              console.log(`[Baileys] Stopped auto-retry after ${reconnectAttempts} failed attempts (code ${code}).`);
            } else {
              const delay = restartRequired ? 100 : 5000;
              console.log(`[Baileys] Connection closed (code ${code}), reconnecting in ${delay}ms...`);
              setTimeout(() => {
                if (fs.existsSync(AUTH_DIR)) {
                  connectBaileys().catch(() => {});
                }
              }, delay);
            }
          }
        }
      });

      return getBaileysStatus();
    } catch (err) {
      status = 'disconnected';
      sock = null;
      lastError = err?.message || 'Failed to initialize Baileys';
      throw err;
    } finally {
      connectingPromise = null;
    }
  })();

  return connectingPromise;
}

async function logoutBaileys() {
  try {
    if (sock) {
      await sock.logout().catch(() => {});
    }
  } finally {
    sock = null;
    status = 'disconnected';
    latestQrDataUrl = null;
    if (fs.existsSync(AUTH_DIR)) {
      fs.rmSync(AUTH_DIR, { recursive: true, force: true });
    }
    await clearBaileysAuthFromPg();
  }
  return getBaileysStatus();
}

async function sendWhatsAppViaBaileys(phone, text) {
  if (!isBaileysConnected()) {
    throw new Error('Baileys is not connected');
  }
  let digits = String(phone || '').replace(/[^\d]/g, '');
  if (digits.length === 11 && digits.startsWith('0')) {
    digits = digits.slice(1);
  }
  if (digits.length === 10) {
    digits = `91${digits}`;
  }
  if (digits.length < 10) {
    throw new Error('Invalid WhatsApp phone number (include country code, e.g. +91...)');
  }

  const jid = `${digits}@s.whatsapp.net`;
  let targetJid = jid;
  try {
    const res1 = await sock.onWhatsApp(jid);
    const check = Array.isArray(res1) ? res1[0] : null;
    if (check && check.exists === false) {
      throw new Error('This number is not registered on WhatsApp');
    }
    if (check?.jid) {
      targetJid = check.jid;
    }
  } catch (err) {
    if (err?.message === 'This number is not registered on WhatsApp') {
      throw err;
    }
    // If onWhatsApp lookup itself failed/timed out in Baileys v7, fall back to direct send
  }

  await sock.sendMessage(targetJid, { text });
  return { delivered: true, mode: 'baileys' };
}

module.exports = {
  connectBaileys,
  logoutBaileys,
  getBaileysStatus,
  getBaileysDiagnostics,
  isBaileysConnected,
  sendWhatsAppViaBaileys
};
