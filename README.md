# Bondly Backend — Phase 1 & Phase 2
> **A Product of Kinetic Code Labs** ([www.kineticcodelabs.in](https://www.kineticcodelabs.in))

Production Node.js + Express + Socket.IO + WebRTC signaling backend for **Bondly**.

## Phase 1 (Completed)
- **Auth & Security:** JWT auth, bcrypt hashing, WhatsApp & Telegram OTP login/signup/2FA/recovery, `@whiskeysockets/baileys` with owner-only `/admin/whatsapp` QR portal (`ADMIN_SECRET` timing-safe lock), security headers, global & auth rate limiters, and 5-attempt OTP brute-force lockout.
- **Social Core:** Posts, Fragments, Vibes (short videos), Stories (24h expiry, reactions, DM replies), 6-emoji reactions, nested comments/replies, shares, search & explore, and real-time notifications.
- **Real-Time Chat & Calls:** Socket.IO messaging (reply, react, forward, edit, unsend, delete for me/everyone, clear chat, typing & online status) and WebRTC voice/video call signaling.
- **Settings & Privacy:** Private account, Close Friends, Blocked, Restricted, Hidden Words, comment audience, sharing controls, notification preferences, and Light/Dark/System theme persistence.
- **Cloud Persistence:** Full 13-table + Baileys session auto-sync & boot hydration with **Neon.tech PostgreSQL** (`FREE_SQL_URL`), **Cloudinary** auto-upload, plus **Supabase Storage** and **MongoDB** integration routes.

## Phase 2 (Roadmap)
- AI content moderation, captioning & smart feed ranking
- TURN relay + multi-user Group Voice/Video Calls & Screen Sharing
- Live Streaming & Voice Notes
- Redis Socket.IO adapter, Web Push (VAPID), and HLS adaptive video streaming

## Setup
```bash
npm install
cp .env.example .env
npm start
```
