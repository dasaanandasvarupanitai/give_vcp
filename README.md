# Proctored Virtual Classroom (give_vcp)

Next.js (App Router) + Firebase + self-hosted LiveKit, deployed together in
Docker on one Hetzner VPS. The existing student portal stays on Vercel and
links into this app.

## Feature map

| Area | Where |
|---|---|
| Silent join flow (`/join?batch=X`) | `app/join/page.tsx` + `app/api/auth-check` + `app/api/token` |
| Dual waiting room (guests + camera-kicked students) | `app/api/waiting-room/*`, `components/WaitingView`, host panel in `components/HostPanel` |
| Proctoring engine (attendance, rejoins, camera tracking) | `app/api/livekit-webhook` → `LiveSessions` |
| 5-minute camera auto-kick | `lib/proctor.ts`, in-app cron in `instrumentation.ts`, manual trigger `app/api/cron/camera-check` |
| One email, one device | `active_sessions` heartbeat: `app/api/token`, `app/api/heartbeat` |
| Host controls (mute/kick/promote/spotlight/breakout/end) | `app/api/controls`, `components/HostPanel` |
| Audio recording (host-only, local MP3) | `app/api/egress` via LiveKit Egress |
| Student room (chat, raise hand, local pin, virtual backgrounds, compliance modals) | `components/VideoRoom`, `components/ChatPanel`, `lib/background.ts` |
| Reports | `app/api/reports`, `app/reports/page.tsx` |

## Setup

1. `cp .env.example .env` and fill in:
   - Firebase web config (NEXT_PUBLIC_*) — **use the same Firebase project as
     the existing portal** so the silent Google handoff works.
   - `FIREBASE_SERVICE_ACCOUNT_KEY` (one-line service account JSON) for the
     backend.
   - LiveKit API key/secret, plus `NEXT_PUBLIC_LIVEKIT_URL` (wss, public) and
     `LIVEKIT_HOST` (internal http URL for server API).
2. Enable Google sign-in in Firebase Auth and put your domains in authorized
   domains.
3. Deploy Firestore rules + indexes:
   ```
   firebase deploy --only firestore:rules,firestore:indexes
   ```
   (or paste `firestore.rules` in the console and create the indexes from
   `firestore.indexes.json`.)
4. Seed hosts: add a document to the `Hosts_Admins` collection:
   `{ email: "teacher@school.com", canAdmin: true }` (via console once).
5. Virtual backgrounds: download
   `selfie_segmenter.tflite` from MediaPipe
   (https://storage.googleapis.com/mediapipe-models/image_segmenter/selfie_segmenter/float16/latest/selfie_segmenter.tflite)
   into `public/models/`. Without it the blur/image toggle disables itself.

## Run

- Dev: `npm run dev` → http://localhost:3000
- Production on the VPS: `docker compose --env-file .env up -d --build`
  - app on :3000 (put Caddy/Traefik in front for TLS)
  - livekit on :7880 (ws) + 7882-7892/udp (media)
  - egress writes MP3s to the `recordings` volume
- External cron (optional; in-app cron runs unless `ENABLE_CRON=false`):
  `* * * * * curl -s "http://localhost:3000/api/cron/camera-check?secret=CRON_SECRET"`

## Security notes

- Clients can never write to Firestore; every write goes through API routes
  that verify the Firebase ID token. Host-only routes re-check `Hosts_Admins`
  server-side on every call.
- `Rooms` and `room_commands` are world-readable (needed for spotlight and
  guest UX); they contain no tokens or personal data. Chat/hands require a
  signed-in session; guests (listeners) don't get chat.
- Proctoring data (`LiveSessions`), roster (`Batches_Students`), waiting lists
  and one-device flags are host-readable only.
- The camera-off 5-minute timer only runs while the session is active; the
  timer is reset when the camera comes back or the participant leaves.

## What is not tested / known trade-offs

- No end-to-end run against real Firebase/LiveKit credentials in this
  environment — verified by a clean production build only. Do one manual test
  class (two browsers) before go-live.
- The MP3 egress file type relies on a recent LiveKit Egress build; if your
  build rejects it, switch to OGG in `app/api/egress/route.ts`.
- Background replacement republishes the camera track; brief re-negotiation
  on toggle is expected.
- One-device enforcement clears on disconnect webhook + a 3-minute stale
  heartbeat sweep; a browser that dies without network can block rejoin for
  up to ~45s.
- IP allowlist compares the left-most `x-forwarded-for` value — make sure your
  proxy sets it correctly, or students' IPs will look wrong.
