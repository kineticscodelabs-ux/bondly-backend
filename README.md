# Bondly Backend

Backend API & Real-Time Signaling Server for **Bondly — Real People, Real Connections.**

## Features
- JWT Auth + Email/Password, WhatsApp OTP, Telegram OTP, 2FA, & Account Recovery
- Baileys WhatsApp client (lightweight, on-demand) + Telegram Bot API
- Posts, Fragments, Vibes (short videos), Stories, Comments, Nested Replies, Reactions & Shares
- Real-Time Messaging & WebRTC Voice/Video Call Signaling via Socket.IO
- Free-tier Integrations: Relational FreeSQL (`pg`), MongoDB Atlas (`mongodb`), Cloudinary, & Supabase Storage

## Setup
```bash
npm install
cp .env.example .env
# Fill in your credentials in .env
npm start
```
