import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { createToken, roomService } from "@/lib/livekit";
import { findUserByEmail, getBatchById } from "@/lib/portal";
import { isEnrolledCached } from "@/lib/roster-cache";
import { rateLimit } from "@/lib/rate-limit";
import { roomRedis } from "@/lib/room-state";
import { COL, type RoomDoc } from "@/lib/types";
import { createSession, indexSession, SESSION_COOKIE } from "@/lib/room-sessions";

/**
 * POST /api/token  { room, batchId? }
 * Verified students + hosts only. Guests never call this — they are admitted
 * from the waiting room with a listener token minted by the backend.
 *
 * Enforces:
 *  - batch membership (or host/sub-host role)
 *  - readmission gate if the student is parked in WaitingRoom (camera kick)
 *  - one email, one device via active_sessions (fresh heartbeat = in use)
 */
const FRESH_HEARTBEAT_MS = 45 * 1000;

export async function POST(req: Request) {
  const t0 = Date.now();
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: { room?: string; batchId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const room = (body.room || "").trim();
  if (!room) return NextResponse.json({ error: "room_required" }, { status: 400 });

  // Flood guard: 12 token mints / min per email (refresh storms, scripted
  // probing). Fail-open by design.
  if (!(await rateLimit(`token:${user.email}`, 12, 60))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const db = adminDb();
  const host = await isHost(user.email, user.uid);

  // Pending readmission gate (kicked students) — waiting OR denied blocks
  // re-entry into this class until the host starts a fresh one.

// A camera-kick blocks re-entry while the ticket is waiting OR denied —
// "Deny" means out of this class until the host starts a fresh one.
function kickBlockActive(d: { status?: string }) {
  const st = d.status;
  return st === "waiting" || st === "denied";
}

  const pending = await db
    .collection(COL.waitingRoom)
    .where("email", "==", user.email)
    .where("room", "==", room)
    .where("reason", "in", ["camera_off", "host_removed"])
    .limit(5)
    .get();
  const blockedTicket = pending.docs.find((d) => kickBlockActive(d.data() as { status?: string }));
  if (blockedTicket) {
    const kd = blockedTicket.data() as { status?: string; reason?: string };
    console.log(`[token] reject ${user.email}: awaiting_readmission (${kd.reason || "?"})`);
    return NextResponse.json(
      { error: "awaiting_readmission", reqId: blockedTicket.id, kickReason: kd.reason || "camera_off" },
      { status: 403 }
    );
  }

  // Role resolution. Guests keep camera+mic but are exempt from the camera rule.
  const roomDoc = await db.collection(COL.rooms).doc(room).get();
  const roomData = roomDoc.exists ? (roomDoc.data() as RoomDoc) : null;
  // Batch resolution: the link's ?batch= is authoritative, but room links and
  // raw refreshes carry none — the Rooms doc always knows this class's batch.
  const batchId = body.batchId || roomData?.batchId || "";
  let role: "host" | "subhost" | "guest" | "student";
  if (host) {
    role = "host";
  } else if (roomData?.subhosts?.includes(user.email)) {
    role = "subhost";
  } else if (roomData?.guests?.includes(user.email)) {
    role = "guest";
  } else {
    if (!batchId) {
      console.log(`[token] reject ${user.email}: batch_required`);
      return NextResponse.json({ error: "batch_required" }, { status: 403 });
    }
    const portalUser = await findUserByEmail(user.email);
    // Roster cache (Redis) — loaded once per class, zero Firestore reads per join.
    const enrolled = await isEnrolledCached(user.email, portalUser?.id || "", batchId);
    if (!enrolled) {
      console.log(`[token] reject ${user.email}: not_enrolled`);
      return NextResponse.json({ error: "not_enrolled" }, { status: 403 });
    }
    role = "student";
  }
  // Class-liveness gate: NO ONE (not even a host re-hitting an old URL) can
  // join a nonexistent or ended room. Only /api/room/create creates rooms.
  if (!roomData) {
    return NextResponse.json({ error: "no_live_class", detail: "No class is live right now." }, { status: 403 });
  }
  if (roomData.isLive !== true) {
    return NextResponse.json({ error: "class_ended", detail: "The host has ended this class." }, { status: 403 });
  }

  const isStaffRole = role === "host" || role === "subhost";

  // Host-tools policy → publish permissions.
  // allowUnmute off: students/guests cannot publish microphone at all.
  // canShare: staff always; others only when the host allowed it (globally or
  // individually). The LiveKit server enforces these beyond the token too.
  const canShare =
    isStaffRole || roomData?.allowShare === true || (roomData?.shareOk?.includes(user.email) ?? false);
  const canUnmute =
    isStaffRole || roomData?.allowUnmute === true || (roomData?.unmuteOk?.includes(user.email) ?? false);
  // ONLY the host joins with mic open. Co-hosts, students, guests all join
  // muted (co-hosts can unmute — staff; students need the host's toggle).
  const startMuted = role !== "host";

  // One email, one device. Hosts/co-hosts are exempt — they legitimately
  // manage the class from more than one surface.
  if (!host) {
    // Atomic mutex around the check-then-act below: two simultaneous POSTs
    // would otherwise BOTH see a free slot and both mint. 10s covers the
    // check+set window; fail-open if Redis is down.
    let lock = null as string | null;
    try {
      lock = (await roomRedis().set(`devlock:${user.email}`, room, "EX", 10, "NX")) === "OK"
        ? `devlock:${user.email}`
        : null;
    } catch {
      lock = null;
    }
    if (!lock) {
      try {
        const holder = await roomRedis().get(`devlock:${user.email}`);
        if (holder && holder !== room) {
          return NextResponse.json(
            { error: "device_limit", detail: "This account is already joining a class on another device." },
            { status: 409 }
          );
        }
      } catch {
        /* Redis down — proceed without the lock */
      }
    }
    const activeRef = db.collection(COL.activeSessions).doc(user.email);
    const active = await activeRef.get();
    if (active.exists) {
      const data = active.data() as { room?: string; lastSeen?: number };
      const fresh = data.lastSeen && Date.now() - data.lastSeen < FRESH_HEARTBEAT_MS;
      // Moving into a breakout of the current room is allowed: it releases the
      // main-room slot because the student is leaving that room.
      const isBreakoutMove = fresh && data.room && room.startsWith(`${data.room}__breakout_`);
      if (isBreakoutMove) {
        await activeRef.delete().catch(() => {});
      } else if (fresh) {
        // A fresh heartbeat alone is NOT proof of presence — a zombie tab
        // keeps beating long after its media connection died. Ask the media
        // server: only a LIVE participant truly holds the slot.
        let inRoom = false;
        try {
          const parts = await roomService().listParticipants(room);
          inRoom = parts.some((p) => p.identity === user.email);
        } catch {
          /* media server unreachable — fall back to the heartbeat truth */
        }
        if (!inRoom) {
          await activeRef.delete().catch(() => {});
          console.log(`[token] ghost slot freed for ${user.email} room=${room}`);
        } else if (data.room !== room) {
          console.log(`[token] reject ${user.email}: device_limit (live in ${data.room})`);
          return NextResponse.json(
            { error: "device_limit", detail: "This account is already live in another class." },
            { status: 409 }
          );
        } else {
          return NextResponse.json(
            { error: "device_limit", detail: "This account is already in this class on another device/tab." },
            { status: 409 }
          );
        }
      }
    }
  }
  const activeRef = db.collection(COL.activeSessions).doc(user.email);
  await activeRef.set({
    email: user.email,
    room,
    name: user.name,
    lastSeen: Date.now(),
  });

  // If the room is legitimately live in Firestore and the host is rejoining
  // after an idle LiveKit timeout, ensure the LiveKit media room exists.
  // Non-hosts can NEVER create a media room.
  if (role === "host") {
    await roomService()
      .createRoom({ name: room, emptyTimeout: 1800, departureTimeout: 1800 })
      .catch(() => {});
  }

  // Real batch display name (portal `batches` collection), for the room header.
  let batchName = "";
  let classCode = "";
  if (batchId) {
    const batch = await getBatchById(batchId);
    if (batch) {
      batchName = batch.name || "";
      classCode = batch.classCode || "";
    }
  }

  const token = await createToken({
    identity: user.email,
    name: user.name,
    room,
    role,
    canShare,
    canUnmute,
    metadata: { batchId, role, email: user.email },
  });

  // Server-side session: the browser gets an opaque HttpOnly cookie, the
  // LiveKit token itself stays in Redis until /api/room-session passes the
  // gate (identity + readmission check).
  const sid = await createSession({
    identity: user.email,
    room,
    role,
    token,
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    name: user.name,
    snapshot: {
      batchName,
      classCode,
      canShare,
      startMuted,
      hostEmail: roomData?.hostEmail || "",
      subhosts: roomData?.subhosts || [],
      guests: roomData?.guests || [],
      shareOk: roomData?.shareOk || [],
      spotlight: roomData?.pinned_speakers || [],
      recordingActive: roomData?.recording?.active || false,
      flags: {
        autoMute: roomData?.autoMute === true,
        allowUnmute: roomData?.allowUnmute === true,
        allowShare: roomData?.allowShare === true,
      },
    },
  });
  await indexSession(room, user.email, sid);
  // The device slot is now held by the Firestore doc + heartbeats — release
  // the join mutex so a refresh 2s later isn't bounced.
  await roomRedis().del(`devlock:${user.email}`).catch(() => {});

  // Room snapshot travels with the token — clients need zero Firestore
  // reads to initialize; live updates arrive over the data channel.
    console.log(`[token] ${user.email} -> ${room} role=${role} in ${Date.now() - t0}ms`);
  const res = NextResponse.json({
    token,
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    role,
    identity: user.email,
    batchName,
    classCode,
    canShare,
    startMuted,
    hostEmail: roomData?.hostEmail || "",
    subhosts: roomData?.subhosts || [],
    guests: roomData?.guests || [],
    shareOk: roomData?.shareOk || [],
    spotlight: roomData?.pinned_speakers || [],
    recordingActive: roomData?.recording?.active || false,
    flags: {
      autoMute: roomData?.autoMute === true,
      allowUnmute: roomData?.allowUnmute === true,
      allowShare: roomData?.allowShare === true,
    },
  });
  console.log(`[token] setting session cookie rsid=${sid.slice(0, 8)}`);
  res.cookies.set(SESSION_COOKIE, sid, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    ...(process.env.NEXT_PUBLIC_APP_URL?.startsWith("https") ? { secure: true } : {}),
    maxAge: 4 * 60 * 60,
  });
  return res;
}
