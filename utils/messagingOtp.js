const { isBaileysConnected, sendWhatsAppViaBaileys } = require('./baileysClient');

async function sendTelegramMessage(chatId, text) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) {
    console.log(`[SIMULATED TELEGRAM -> ${chatId}]: ${text}`);
    return { delivered: true, mode: 'simulated' };
  }

  const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, text })
  });
  const data = await res.json();
  if (!data.ok) {
    throw new Error(data.description || 'Telegram API error');
  }
  return { delivered: true, mode: 'live' };
}

async function sendWhatsAppMessage(phone, text) {
  if (isBaileysConnected()) {
    return sendWhatsAppViaBaileys(phone, text);
  }

  const token = process.env.WHATSAPP_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!token || !phoneNumberId) {
    console.log(`[SIMULATED WHATSAPP -> ${phone}]: ${text}`);
    return { delivered: true, mode: 'simulated' };
  }

  const cleanPhone = phone.replace(/[^0-9]/g, '');
  const res = await fetch(`https://graph.facebook.com/v21.0/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      to: cleanPhone,
      type: 'text',
      text: { body: text }
    })
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error?.message || 'WhatsApp API error');
  }
  return { delivered: true, mode: 'live' };
}

async function dispatchOtp(channel, target, code, purpose) {
  const labels = {
    login: 'Login',
    signup: 'Signup',
    '2fa': '2FA Verification',
    recovery: 'Account Recovery'
  };
  const msg = `Bondly ${labels[purpose] || 'Verification'} Code: ${code}. Valid for 5 minutes. Do not share this code.`;
  if (channel === 'telegram') {
    return sendTelegramMessage(target, msg);
  }
  if (channel === 'whatsapp') {
    return sendWhatsAppMessage(target, msg);
  }
  throw new Error('Unsupported channel. Use telegram or whatsapp.');
}

module.exports = {
  sendTelegramMessage,
  sendWhatsAppMessage,
  dispatchOtp
};
