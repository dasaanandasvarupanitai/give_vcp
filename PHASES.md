# give_vcp — Full Phase Plan & Live Status

Written 2026-09-20, end of session. This is the complete handoff: what works,
what is broken RIGHT NOW (with evidence), and every phase in detail.
Next session: read this file top to bottom before touching anything.

---

## 0. HARD RULES (never break these)

1. **NEVER write/create/modify/delete ANY Firestore document without the
   user's explicit permission, given at that moment, for that specific action.**
   Portal collections (`batches`, `users`, `enrollments`, `Batches_Students`,
   `Hosts_Admins`) are READ-ONLY forever. App collections (`Rooms`,
   `WaitingRoom`, `LiveSessions`, `active_sessions`, `ClassArchive`,
   `room_commands`, `room_hands`, `room_messages`) are written only by the
   RUNNING APP during normal use — never by agent-run scripts.
   Diagnostic scripts must be read-only. `scripts/diag-state.mjs` is read-only
   and safe to run anytime.
2. Guests (accounts not enrolled in the batch) must never cause writes to
   portal data. Their tickets live only in `WaitingRoom`.
3. Evidence before claims. If not verified, say "not verified". Never claim a
   fix works without testing the full chain.
4. New features/UI = present plan, get explicit yes first. Bug fixes proceed
   autonomously (but never via DB writes).
5. **Verify every deploy**: after `docker compose up -d --build`, grep the
   container for a marker string from the new code, e.g.
   `docker exec give_vcp-app-1 grep -rl "SOME-NEW-STRING" /app/.next/server`
   A cancelled build once shipped nothing while I reported it as fixed.

---

## 1. LIVE BUGS — STATUS 2026-09-20 (FIXED + DEPLOYED, MARKER-VERIFIED, USER RE-TEST PENDING)

Both bugs below were fixed and deployed in one build (verified by grepping the
container: `already_enrolled`, `re-mint`, `room->batch`, `subhosts` in the
manage chunk; app HTTP 200; boot logs clean). The app is NOT ruined — two
route guards caused everything seen in the last test round.

### Bug 1 — Valid student lands in the waiting list — FIXED

Was: `/api/auth-check` returned `guest` (reason `no_batch`) for ANY signed-in
user when the link carried no `?batch=` param — it never resolved the batch
from the room. `/api/token` likewise returned `batch_required` instead of
using the Rooms doc. The knock route then created a `not_in_batch` guest
ticket (it had no enrollment check at all).

Fixed (3 layers):
1. auth-check: resolves batchId from the Rooms doc on `?room=` links; returns
   `batchId` to the client.
2. token route: `batchId = body.batchId || roomData?.batchId` before the
   student enrollment check (and everywhere downstream).
3. knock route backstop: a signed-in user whose email IS on the room's batch
   roster gets `409 already_enrolled` + batchId — the client retries the token
   flow and enters directly. An enrolled student can never reach the guest
   queue now.

### Bug 2 — Guest admit "not working" (re-appears in waiting list) — FIXED

Was: an admitted guest who re-opened/refreshed the link knocked FRESH (the
duplicate-guard only reused `waiting` tickets), and the admitted ticket's
one-time token was already consumed, so even resuming it gave no entry.

Fixed:
1. knock route: reuses an ADMITTED ticket for the same email+room (log
   `[wr] resume admitted`).
2. status route: admitted ticket with consumed token → RE-MINTS a fresh token
   (log `[wr] re-mint`), creates the Redis session + rsid cookie — one Admit
   = entry for the whole class, refreshes included. Dead class → returns
   `ended` instead (liveness checked).
3. knock route: dead/absent room → `403 no_live_class` (no more tickets
   nobody can ever admit).
4. Anonymous guests (no Google account): the join page remembers their ticket
   in sessionStorage (`wr_ticket:<room>`) and resumes it on refresh; a
   "Ask again" button appears on denied for a clean re-knock.
5. manage route: co-hosts of the room can now list/admit/deny (user flow:
   "admin/host/co-host admit them") — was portal-teacher-only.

### Bug 3 — /api/token latency (OPEN, secondary)
Log showed `in 5534ms`. Candidates: readmission query, roomDoc read,
activeSessions read+write. Add per-step timing logs next. Not blocking.

### Kicked-student re-entry hardening (deployed 2026-09-20 after user question)
The re-mint only ever applies to `admitted` tickets; a camera-kicked student's
ticket is `waiting`/`denied`. Two extra guards close every edge:
1. proctor cron: at kick time it ENDS all older ADMITTED camera_off tickets
   for that person+room (log `[cron] ended N stale admitted ticket(s)`) — a
   saved ticket ID can never become a re-entry pass after a fresh kick.
2. status route: re-mint refuses (returns `ended`) if an open waiting/denied
   camera_off ticket exists for the identity (log `[wr] re-mint refused, open
   kick`) — covers races and manual replays.
Full kicked-student chain: refresh → session revoked + token 403 → waiting
room; new browser → same 403; held LiveKit JWT → webhook bounce (~1s);
old admitted ticket poll → ended. Only camera-on auto-readmit or a fresh
host/co-host admit re-opens entry.

### Not bugs (verified fine)
- Camera cron idle and healthy (`watched=0`), EGRESS excluded.
- Room state itself healthy; recordings/blur/chat/mic policies untouched.

---

## 2. WHAT IS VERIFIED WORKING (as of the last green test round)

Do not touch these without re-testing them after any change near them:

- **Recordings, all 5 layers**: audio-only MP3 via LiveKit egress
  (network_mode host, bind mount /var/lib/give_vcp/recordings, api_key devkey
  in egress.yaml, redis in livekit.yaml). End-class drains Redis chat →
  ClassArchive (1 write) → stops egress → 800ms → deleteRoom. Host-only
  download (?token= auth) + delete in /admin. VERIFIED in dashboard.
- **Blur/backgrounds v2**: MediaPipe selfie_multiclass_256x256, GPU→CPU
  fallback chain, temporal smoothing, frame-skip, immutable cache headers.
  User confirmed "amazing". Model served from our own /models route.
- **Server-authoritative chat + hands**: /api/room/say + /api/room/state,
  Redis room state (chat LIST capped 500, hands HASH), pub/sub push.
  Private threads (student↔staff only, staff mirror in Redis with Rooms-doc
  fallback), conversation-list UI, unread dots.
- **Waiting room core**: Redis pub/sub instant host list (SSE with token in
  query param — EventSource can't send headers), 10s safety poll, optimistic
  admit/deny, two sections (guests vs camera-kick readmissions).
- **Camera 5-min auto-kick**: cron via RoomService.listParticipants (LiveKit
  1.13.7 NEVER emits track_muted webhooks — proven), excludes EGRESS
  participants, guests, listeners, staff. Kick = ticket first → camera_kick
  data message → session revoke → removeParticipant → camera released so the
  armer can reopen it.
- **Auto-readmit**: kicked student turns camera on → /api/waiting-room/camera
  → session + cookie → back in class muted. CameraArmer component with
  per-error-name messages (NotAllowed vs NotReadable = camera busy).
- **Entry gates**: /room mounts → /api/room-session (rsid cookie, Redis
  session) OR fallback /api/token. Both check: identity match, readmission
  ticket (waiting OR denied blocks = deny has teeth), class liveness
  (Rooms.isLive). Host ends class → everyone else gets class_ended /
  no_live_class. Back-button + bfcache bypass closed (pageshow reload guard).
- **Admit-override**: host Admit ends all older waiting/denied tickets for
  that identity+room (fixes old denials locking guests out) — DEPLOYED and
  marker-verified in container. (Bug 2 above is the remaining hole: a knock
  that happens AFTER an admit.)
- **Mic policy**: only host joins unmuted. Everyone else (co-host, student,
  guest) joins muted; allowUnmute off by default = server removes MICROPHONE
  from canPublishSources (media-server enforced, not just UI).
- **Host end-class**: host → /admin directly. Students/guests get farewell,
  no links back in.
- **Enrollment caching**: roster cached in Redis (5-min TTL, warmed at class
  create, dropped at class end) — zero Firestore reads per join. Cache-miss
  falls back to Firestore reload (verified in lib/roster-cache.ts).
- **/admin access**: host/subhost only. No co-host or student can reach it.

### Known quirks (accepted for now)
- LiveKit 1.13.7: no track_muted/unmuted webhooks ever — camera state comes
  from the cron polling listParticipants. LiveSessions camera_on/off_ms
  accounting via webhooks is therefore partly dead; cron map is the truth.
- Phone browsers untested (needs VPS with real certs — local WSL + IP + :7880
  doesn't work on phones reliably).
- data channel: sendData needs options-object; no useRoom — own Room instance,
  hooks INSIDE components (Next.js SSR safety).

---

## 3. PHASES IN DETAIL

### Phase 0 — Housekeeping (DONE)
- [x] Diagnostic scripts moved under `scripts/`, all read-only by default
      (`diag-state.mjs` = Rooms/WaitingRoom/LiveSessions dump).
- [x] `how to run.txt` = user's run sheet (up/down/build/logs/prune).

### Phase 1 — Two-account functional test (DONE — user-verified 2026-09-21)
Everything in section 2 was found and fixed during these rounds. User
re-tested 2026-09-21 and confirmed the whole matrix ("everything is
perfectly working"):
- [x] Valid student opens the link WITHOUT `?batch=` (raw /join?room= link) →
      enters directly, does NOT appear in the host's waiting list.
- [x] Guest: fresh knock → Admit → enters; then re-opens the SAME link →
      enters again immediately (no second Admit needed).
- [x] Co-host can see the Waiting tab list and Admit/Deny from it.
- [x] Guest denied → "Ask again" button → new knock appears in host list.
- [x] Kicked student: 100 refreshes → waiting room; new browser → waiting
      room; camera on → auto-entry muted.
- [x] Deny → locked out of THIS class until host admits (fresh class clears).
- [x] Recording: MP3 visible in /admin, plays, downloads, deletes.
- [x] Co-host promote mid-class (mic becomes available).
- [ ] Reports page (REBUILT 2026-09-21, deployed + marker-verified, user
      test pending): /reports = batch picker → class list (ended + LIVE) →
      STUDENT-ONLY table (roster rows; host/co-host/guest/bot never listed).
      Columns: Attendance (Present/Absent), Joined, Left (or "still in"),
      Video OFF count, Video ON total, ON % of class, ON % of own time,
      Kicked (5-min rule), Rejoins. Data: cron samples every student's
      camera once a minute into Redis `camstats:<room>` (±1 min accuracy,
      gap >5min counts nothing); end_class drains camStats + exact webhook
      join/leave rows into ClassArchive (always written now, chat or not);
      Rooms.endedAt stamps class length. Stats begin with classes run on/
      after 2026-09-21 — old classes have no camera data by design.
- [ ] Re-test the 2026-09-21 fixes (deployed + marker-verified, not yet
      live-tested): localhost:3000 = 307 → /admin (landing page deleted,
      HomeBanner/HomeRedirect removed; only sign-in left = Google button on
      /admin for a browser with no session); kicked student "Ask again" →
      new knock in the host Waiting tab ("Students — readmission") → Admit →
      back in as STUDENT (camera rule re-applies; CameraArmer only for
      camera_off kicks, host_removed waits for a human admit).

### Phase 2 — Hardening & security (PARTLY DONE)
Done:
- [x] Server-side sessions (rsid HttpOnly cookie → Redis, 6h TTL, reverse
      index per room+identity) — no tokens in localStorage.
- [x] Server-authoritative chat/hands with membership check.
- [x] Roster cache — no per-join Firestore reads.
- [x] allowUnmute/canShare enforced in the LiveKit token (media server level).
- [x] EGRESS exclusion in camera cron.
Remaining (in priority order):
- [ ] HIGH: repo → WSL filesystem (build from /mnt/c is slow and once caused
      a cancelled build that silently shipped nothing).
- [ ] HIGH: secrets out of the image (env file / docker secrets, not baked).
- [ ] Token TTL: currently 12h — cut to ~4h (class length) in
      lib/livekit.ts createToken default.
- [ ] Rate limiting on /api/room/say, /api/waiting-room/request (Redis
      counters) — currently unthrottled.
- [ ] CSP + HSTS headers in next.config / middleware.
- [ ] New-teacher claim self-heal: if Hosts_Admins says teacher but batch
      owner disagrees, resolve to not-host (currently trusts claim).
- [ ] Roster chunking if a batch exceeds 500 students (Firestore `in` limits
      in batchRoster).
- [ ] Recording retention policy (auto-delete after N days? user to decide).
- [ ] Firestore rules: narrow the teacher wildcard rules (draft exists,
      NOT published — publishing needs explicit user permission per Rule 1).
- [ ] User-side: 2FA on teacher Google accounts.

### Phase 3 — Operations (OPEN)
- [ ] Runbook: cold start after PC restart, common failures, restore steps
      (extend `how to run.txt`).
- [ ] Sentry (or self-hosted GlitchTip) for app errors.
- [ ] Uptime check on / + LiveKit 7880 (simple cron or Uptime Kuma).
- [ ] Loki (or docker logs rotation) for log retention.
- [ ] Firestore backups: scheduled exports (needs user permission to enable).
- [ ] Recordings off-node backup (rsync to second disk/VPS — recordings are
      host-machine-local by design).

### Phase 4 — Testing & CI (OPEN)
- [ ] ESLint + strict TS pass (no new `any`).
- [ ] Unit tests: room-state helpers, kickBlockActive, roster-cache fallback,
      PM permission rule (the transposed-rule bug class).
- [ ] Playwright E2E: join as host+student, waiting-room admit/deny, kick →
      camera-on readmit, end-class locks everyone out.
- [ ] CI: typecheck + build + tests on every change before deploy.
- [ ] Staging environment (second compose project on another port).

### Phase 5 — UX depth (OPEN, user-visible polish)
- [ ] Gallery pagination / virtualization — CRITICAL before 50+ participants
      (current allTiles render will crawl).
- [ ] Breakout rooms UI (backend channel exists; session-based flow done,
      needs the host-side panel).
- [ ] Speaker view refinements (fill/fit modes exist on ParticipantTile).
- [ ] Noise suppression toggle (LiveKit browser noiseCancellation).
- [ ] /admin polish: class cards, filters, batch grouping.
- [ ] In-app audio playback page (currently download-to-play).
- [ ] Reports depth: camera-off minutes from cron truth, rejoin counts,
      per-class CSV export.

### Phase 6 — Scale & infra (OPEN)
- [ ] Host waiting-list SSE → Redis pub/sub fan-out for multi-instance safety
      (single-instance works; the wr: channels are per-request).
- [ ] Multi-node app behind a shared Redis (currently single container —
      fine for 200 students per capacity answer).
- [ ] TURN server (coturn) for strict NATs — before real-world mobile users.
- [ ] Static assets (models ~16MB blur file) behind CDN or long-cache.
- [ ] Load test: 200 synthetic joins (LiveKit load tester) before first real
      big class.
- [ ] External security review of token/session gates.

Capacity answer (already given, keep for reference): Contabo 6vCPU/12GB/
300Mbit handles ~200 students for audio-only + SFU relay; blur runs on each
client's own device (Zoom model) so the server spends nothing on video
processing.

---

## 4. RUN / DEPLOY / VERIFY (Windows + WSL)

```bash
# Start after PC restart — nginx front door + BOTH app colors + livekit/redis/egress
wsl -u root -e bash -c "cd /mnt/c/Users/sahaa/Documents/github_anandasvarupa/give_vcp && docker compose up -d"

# Deploy after code changes — ZERO DOWNTIME (build + health-check + flip + reload)
wsl -u root -e bash -c "cd /mnt/c/Users/sahaa/Documents/github_anandasvarupa/give_vcp && ./deploy.sh"

# Instant rollback (old color still running): flip deploy/upstream.conf, then
docker compose exec web nginx -s reload

# VERIFY the deploy actually shipped (pick a marker string from the new code)
# The SERVING color is whatever deploy/upstream.conf names:
wsl -u root -e bash -c "docker exec give_vcp-app-blue-1 grep -rl 'UNIQUE-NEW-CODE-STRING' /app/.next/server"

# App logs (serving color = cat deploy/upstream.conf)
wsl -u root -e bash -c "docker logs --tail 100 -f give_vcp-app-blue-1"
# Front-door logs
wsl -u root -e bash -c "docker logs --tail 100 -f give_vcp-web-1"

# Read-only state dump (safe anytime)
node scripts/diag-state.mjs

# Stop
wsl -u root -e bash -c "cd /mnt/c/Users/sahaa/Documents/github_anandasvarupa/give_vcp && docker compose down"
```

Containers: give_vcp-web-1 (nginx, owns :3000), give_vcp-app-blue-1 +
give_vcp-app-green-1 (both always up; deploy flips between them; proctoring
cron is leader-locked to one runner), give_vcp-livekit-1, give_vcp-redis-1,
give_vcp-egress-1. Recordings on host at /var/lib/give_vcp/recordings (WSL).
Deploy history: a cancelled build once shipped nothing while reported fixed —
ALWAYS marker-verify the SERVING color.
---

## 5. KEY FILE MAP

- `app/api/token/route.ts` — student/host entry gate (Bug 1 lives here)
- `app/api/room-session/route.ts` — the session gate on /room mount
- `app/api/waiting-room/request/route.ts` — knock (Bug 2 lives here)
- `app/api/waiting-room/manage/route.ts` — host list/admit/deny (admit-override here)
- `app/api/waiting-room/status/route.ts` — poll + twin-heal
- `app/api/waiting-room/notify/route.ts` — guest SSE wake
- `app/api/waiting-room/camera/route.ts` — auto-readmit on camera-on
- `app/api/room/say/route.ts` — server chat/hands (PM rule here)
- `app/api/controls/route.ts` — end_class / spotlight / flags / promote
- `app/api/recordings/route.ts` — list/download/delete (host-only)
- `lib/proctor.ts` — camera cron (EGRESS exclusion here)
- `lib/room-state.ts`, `lib/room-sessions.ts`, `lib/roster-cache.ts`,
  `lib/realtime.ts`, `lib/kv.ts` — Redis layer
- `lib/background.ts` — blur v2 pipeline
- `components/VideoRoom.tsx` — the room client (entry, kick overlay, toolbar)
- `components/WaitingView.tsx`, `CameraArmer.tsx`, `ChatPanel.tsx`,
  `HostPanel.tsx` — UI surfaces
- `docker-compose.yml`, `egress.yaml` — infra wiring
