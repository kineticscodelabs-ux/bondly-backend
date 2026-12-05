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

function getBaileysStatus() {
  return {
    status,
    connected: status === 'connected',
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
      const { useMultiFileAuthState, DisconnectReason, fetchLatestBaileysVersion, Browsers } = mod;

      if (typeof makeWASocket !== 'function') {
        throw new Error('Could not resolve makeWASocket from @whiskeysockets/baileys');
      }

      const { state, saveCreds } = await useMultiFileAuthState(AUTH_DIR);
      const { version } = await fetchLatestBaileysVersion().catch(() => ({ version: [2, 3000, 1020608463] }));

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
          scheduleAuthSync();
          console.log('[Baileys] WhatsApp connected!');
        } else if (connection === 'close') {
          const code = lastDisconnect?.error?.output?.statusCode;
          const loggedOut = code === DisconnectReason.loggedOut;
          const restartRequired = code === DisconnectReason.restartRequired || code === 515;
          sock = null;
          latestQrDataUrl = null;
          status = 'disconnected';
          if (loggedOut) {
            fs.rmSync(AUTH_DIR, { recursive: true, force: true });
            clearBaileysAuthFromPg();
            console.log('[Baileys] Session logged out and cleared.');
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
      });

      return getBaileysStatus();
    } catch (err) {
      status = 'disconnected';
      sock = null;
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
  const digits = String(phone || '').replace(/[^\d]/g, '');
  if (digits.length < 8) {
    throw new Error('Invalid WhatsApp phone number');
  }

  const jid = `${digits}@s.whatsapp.net`;
  const [check] = await sock.onWhatsApp(jid);
  if (!check?.exists) {
    throw new Error('This number is not registered on WhatsApp');
  }

  await sock.sendMessage(check.jid, { text });
  return { delivered: true, mode: 'baileys' };
}

module.exports = {
  connectBaileys,
  logoutBaileys,
  getBaileysStatus,
  isBaileysConnected,
  sendWhatsAppViaBaileys
};
