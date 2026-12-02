import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { createToken } from "@/lib/livekit";
import { createSession, getSession, indexSession, SESSION_COOKIE } from "@/lib/room-sessions";
import { rateLimit } from "@/lib/rate-limit";
import { getBatchById } from "@/lib/portal";
import { COL, type RoomDoc, type WaitingRoomDoc } from "@/lib/types";

/**
 * POST /api/waiting-room/enter { room }
 * THE guest entry gate — the room page's fallback for people who are not on
 * the roster. The host's Admit created an admitted ticket ("something on our
 * server"); this route turns that admission into a live entry:
 *   - caller = signed-in user (email) OR the holder of this room's rsid
 *     session (anonymous guest_<id>)
 *   - newest ADMITTED ticket for identity+room must exist
 *   - class must be live; no open camera-kick may exist for the identity
 * Then: fresh token + server session + cookie, token-route-shaped response.
 */
export async function POST(req: Request) {
  const t0 = Date.now();
  let body: { room?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const room = (body.room || "").trim();
  if (!room) return NextResponse.json({ error: "room_required" }, { status: 400 });

  const user = await requireUser(req);
  const cookieHeader = req.headers.get("cookie") || "";
  const sid = cookieHeader
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith("rsid="))
    ?.slice(5);

  // Identity = signed-in email, or the anonymous session for THIS room.
  let identity = "";
  let byGuestId = false;
  if (user) {
    identity = user.email;
  } else {
    const session = await getSession(sid).catch(() => null);
    if (session && session.room === room && session.identity) {
      identity = session.identity;
      byGuestId = identity.startsWith("guest_");
    }
  }
  if (!identity) {
    console.log("[wr-enter] rejected: no identity");
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }

  // 15 entries/min per PERSON (not per room — guests must not starve each
  // other). Admitted guests poll this while connecting; more = scripted
  // mint-farming. Fail-open.
  if (!(await rateLimit(`wrenter:${identity}`, 15, 60))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  // Newest ADMITTED ticket for this person + room.
  const q = byGuestId
    ? adminDb()
        .collection(COL.waitingRoom)
        .where("guestId", "==", identity)
        .where("room", "==", room)
        .where("status", "==", "admitted")
        .limit(5)
        .get()
    : adminDb()
        .collection(COL.waitingRoom)
        .where("email", "==", identity)
        .where("room", "==", room)
        .where("status", "==", "admitted")
        .limit(5)
        .get();
  const snap = await q.catch(() => null);
  const newest = snap && !snap.empty
    ? snap.docs.reduce((a, b) =>
        ((b.data() as WaitingRoomDoc).requestedAt || 0) >
        ((a.data() as WaitingRoomDoc).requestedAt || 0) ? b : a
      )
    : null;
  if (!newest) {
    console.log(`[wr-enter] rejected: no admission for ${identity}`);
    return NextResponse.json({ error: "no_admission" }, { status: 403 });
  }
  const data = newest.data() as WaitingRoomDoc;

  // Class must be live — admission never outlives the class.
  const roomDoc = await adminDb().collection(COL.rooms).doc(room).get().catch(() => null);
  const roomData = roomDoc?.exists ? (roomDoc.data() as RoomDoc) : null;
  if (!roomData || roomData.isLive === false) {
    return NextResponse.json(
      { error: "class_ended", detail: "The host has ended this class." },
      { status: 403 }
    );
  }

  // Open camera-kick or host-removal blocks even an older admission:
  // only camera-on auto-readmit or a fresh host admit re-opens entry.
  {
    const kickField = byGuestId ? "guestId" : "email";
    const kicks = await adminDb()
      .collection(COL.waitingRoom)
      .where(kickField, "==", identity)
      .where("room", "==", room)
      .where("reason", "in", ["camera_off", "host_removed"])
      .limit(10)
      .get()
      .catch(() => null);
    const blocked = kicks?.docs.some(
      (d) =>
        d.id !== newest.id &&
        ["waiting", "denied"].includes((d.data() as WaitingRoomDoc).status || "")
    );
    if (blocked) {
      console.log(`[wr-enter] rejected: open kick for ${identity}`);
      return NextResponse.json({ error: "awaiting_readmission" }, { status: 403 });
    }
  }

  const canShare =
    roomData?.allowShare === true || (roomData?.shareOk?.includes(identity) ?? false);
  const canUnmute =
    roomData?.allowUnmute === true || (roomData?.unmuteOk?.includes(identity) ?? false);
  const role = data.role === "student" ? "student" : "guest";
  const token = await createToken({
    identity,
    name: data.name || identity,
    room,
    role,
    canShare,
    canUnmute,
    metadata: { batchId: data.batchId || "", role, email: data.email || "" },
  });

  // Same policy snapshot shape the token route returns.
  let batchName = "";
  let classCode = "";
  if (data.batchId) {
    const batch = await getBatchById(data.batchId).catch(() => null);
    if (batch) {
      batchName = batch.name || "";
      classCode = batch.classCode || "";
    }
  }

  const sidNew = await createSession({
    identity,
    room,
    role,
    token,
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    name: data.name || "",
    snapshot: {
      batchName,
      classCode,
      canShare,
      startMuted: true,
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
  await indexSession(room, identity, sidNew).catch(() => {});
  console.log(`[wr-enter] ${identity} -> ${room} role=${role} in ${Date.now() - t0}ms`);

  const res = NextResponse.json({
    token,
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    role,
    identity,
    batchName,
    classCode,
    canShare,
    startMuted: true,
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
  res.cookies.set(SESSION_COOKIE, sidNew, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    ...(process.env.NEXT_PUBLIC_APP_URL?.startsWith("https") ? { secure: true } : {}),
    maxAge: 6 * 60 * 60,
  });
  return res;
}
