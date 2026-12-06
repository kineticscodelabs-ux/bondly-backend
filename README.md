# Bondly — Real People, Real Connections (Backend & ML Engine)

> **A Product of Kinetic Code Labs** ([www.kineticcodelabs.in](https://www.kineticcodelabs.in))

Production **Node.js + Express + Socket.IO + WebRTC + Closed-Loop ML** backend powering **Bondly** — a human-centric, real-time social networking platform.

- **Live Web App:** https://bondly-frontend.vercel.app · https://bondly-kineticcodelabs.vercel.app
- **Live API:** https://bondly-backend-etbj.onrender.com
- **Frontend Repo:** https://github.com/kineticscodelabs-ux/bondly-frontend
- **Backend Repo:** https://github.com/kineticscodelabs-ux/bondly-backend

---

## System Architecture

```text
┌───────────────────────────┐      HTTPS / REST + Socket.IO       ┌──────────────────────────────────────┐
│  Bondly Frontend (React)  │ ◄─────────────────────────────────► │  Bondly Backend (Node.js + Express)  │
│  • Feed, Vibes, Stories   │                                     │  • Auth & OTP (WhatsApp + Telegram)    │
│  • Immersive Reels + E2EE │                                     │  • WebRTC Signaling + Live + Co-Vibe │
│  • Telemetry SDK (4.5s)   │ ──► POST /api/ml/telemetry ───────► │  • 4-Stage ML & Online SGD Engine    │
└───────────────────────────┘                                     └──────────────────┬───────────────────┘
                                                                                     │
                       ┌─────────────────────────────┬───────────────────────────────┴──────────────────┐
                       ▼                             ▼                                                  ▼
            ┌──────────────────┐         ┌───────────────────────┐                        ┌──────────────────────────┐
            │  SQLite (WAL)    │ ──────► │ Neon.tech PostgreSQL  │                        │ Cloudinary / Supabase    │
            │  Fast local read │  async  │ Boot hydration & sync │                        │ + Optional Gemini AI     │
            └──────────────────┘  sync   └───────────────────────┘                        └──────────────────────────┘
```

---

## Implemented Features (Phase 1 + Phase 2 + Closed-Loop ML)

### 1. Real-Time Closed-Loop ML & Personalization Engine (`utils/mlEngine.js`, `routes/ml.js`)
- **Implicit Telemetry Ingestion (`/api/ml/telemetry`):** Tracks `dwell_ms`, `scroll_velocity`, `fast_swipe` (`<1s`), `skip` (`<1.3s`), `vibe_watch` %, `vibe_replay`, `video_unmute`, `image_zoom`, `caption_expand`, `comment_hesitation`, `search`, and `not_interested` with in-batch deduplication.
- **4-Stage Recommendation Pipeline (`rankPostsForUser`):**
  1. **Candidate Generation:** Social graph (`close_friend`, DM frequency, `follows`) + topic & velocity retrieval.
  2. **Multi-Objective Online Ranking:** Combines `wWatch·P(watch) + wDmShare·P(dm_share) + wComment·P(comment) + wLike·P(like) - wSkip·P(skip)` with dual-space vector cosine similarity (`vec_hash_64` & `vec_neural_768`), Lookalike Cohort predictions (6h cached), proximity co-location, and device/network context.
  3. **Diversity & Integrity Re-Ranking:** Prevents back-to-back same-creator posts, enforces topic diversity, reserves a ~14% Epsilon-Greedy cold-start exploration slot, and applies **Frustration Recovery** & **Prefrontal Fatigue (`Cognitive Calm`)** stabilization.
  4. **Real-Time Session Feedback Loop:** Blends 35% in-memory Live Session Vector with 65% Long-Term User Profile.
- **Self-Optimizing Online SGD Trainer (`/api/ml/train`):** Tunes per-user action weights (`wWatch`, `wDmShare`, `wComment`, `wLike`, `wSkip`) with weight clamping (`[0.2, 6.0]`), gradient clipping (`[-0.5, 0.5]`), and prior regularization.
- **Offline Evaluation (`/api/ml/evaluate`):** Computes counterfactual **NDCG@10** vs chronological baseline and **Pairwise AUC** over historical telemetry.
- **Multimodal Content DNA (`GEMINI_VISION_MODEL`, `GEMINI_EMBEDDING_MODEL`):** Local 64-dim signed FNV-1a lexical hashing + optional Google Gemini Vision (`gemini-2.0-flash`) for captionless image tagging and `text-embedding-004` 768-dim neural embeddings.
- **Creator Data Analysis & AI Coach (`/api/analytics/creator`):** Real telemetry-backed 24h peak activity curve, format retention/skip rates, mood breakdown, and next-post predictions.

### 2. Authentication, Security & Messaging Bridge
- **Auth & 2FA:** JWT + `bcryptjs`, passwordless **WhatsApp OTP** (`@whiskeysockets/baileys`) & **Telegram Bot OTP**, 2FA verification, and account recovery.
- **Cross-App WhatsApp & Telegram Bridge:** Post Fragments/Stories directly from WhatsApp/Telegram and receive offline missed-call & Close Friend alerts.
- **Hardening:** Security headers, global & auth rate limiters, 5-attempt OTP brute-force lockout, WebRTC `call:offer` / `call:ice-candidate` block-list enforcement, and owner-only `/admin/whatsapp` QR portal (`ADMIN_SECRET`).

### 3. Social Core, Real-Time Chat, Calls & Communities
- **Content & Studio:** Posts, Fragments, Vibes (short videos), 24h Stories, multi-photo collages, polls, AMA boxes, Collab posts, Trial Vibes, Time Capsule scheduled posts, and Golden Invite Passes.
- **Real-Time Messaging & WebRTC:** Socket.IO DMs (reply, react, forward, edit, unsend, vanish mode, E2EE key exchange), WebRTC voice/video calls with TURN support, Bondly Live streams, Watch Together (Co-Vibe synced rooms), Groups/Interest Pods, and Opt-in Nearby Radar.
- **Trust & Wellbeing:** Live Selfie Verification (`Verified Human`), Inner Circle Bond Scores, Quiet Mode, Custom Feed Algorithm sliders, and transparent **My Algorithm DNA**.

---

## Setup

```bash
npm install
cp .env.example .env
npm start
```

### Key Environment Variables
- `PORT` — Server port (default `5000`)
- `JWT_SECRET` — Secret for signing JWTs
- `FRONTEND_URL` — Allowed frontend origin(s)
- `FREE_SQL_URL` — PostgreSQL connection string (Neon.tech) for boot hydration & sync
- `CLOUDINARY_URL` — Cloud media storage
- `GEMINI_API_KEY` *(optional)* — Enables Gemini Vision, 768-dim embeddings, AI captions & smart replies
- `GEMINI_VISION_MODEL` *(optional, default `gemini-2.0-flash`)*
- `GEMINI_EMBEDDING_MODEL` *(optional, default `text-embedding-004`)*
