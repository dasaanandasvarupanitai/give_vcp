import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { createToken } from "@/lib/livekit";
import { createSession, indexSession, SESSION_COOKIE } from "@/lib/room-sessions";
import { rateLimit } from "@/lib/rate-limit";
import { getBatchById } from "@/lib/portal";
import { COL, type RoomDoc, type WaitingRoomDoc } from "@/lib/types";

/**
 * GET /api/waiting-room/status?reqId=...&room=...
 * THE waiting screen's poll. Answers "what is THIS PERSON's state in this
 * room" — resolved by identity (signed-in email, or the guest's HttpOnly
 * wr_guest cookie), NEVER by a single ticket id. The host's Admit lands on
 * one specific ticket doc; duplicate knocks may have created siblings; the
 * waiter may be polling any of them. Identity resolution makes that mismatch
 * impossible to see: newest ADMITTED ticket for the identity+room wins, then
 * newest waiting, then denied. One Admit = entry, whichever card was clicked.
 *
 * FAIL-SAFE RULE: "ended" is a TERMINAL answer on the client (the poll stops
 * forever), so it is returned ONLY on positive evidence — the Rooms doc was
 * read and isLive === false. A failed/unreadable Rooms doc (transient
 * Firestore hiccup) must answer "waiting": the next poll self-heals. Treating
 * a failed read as "not live" once showed a live class's kicked student
 * "The class has ended" for the rest of the class.
 */

/** Positively-known liveness. false = room verified dead (doc missing or
 * isLive === false — same semantics as the knock route). null = could not
 * read (network) — the caller must NOT conclude "ended" from this. */
async function roomLive(
  db: ReturnType<typeof adminDb>,
  room: string
): Promise<boolean | null> {
  try {
    const rd = await db.collection(COL.rooms).doc(room).get();
    if (!rd.exists) return false;
    return ((rd.data() as { isLive?: boolean }).isLive ?? true) !== false;
  } catch {
    return null;
  }
}

export async function GET(req: Request) {
  const url = new URL(req.url);
  const reqId = url.searchParams.get("reqId") || "";
  const qGuest = url.searchParams.get("guestId") || ""; // legacy clients
  const qRoom = url.searchParams.get("room") || "";
  if (!reqId && !qRoom) return NextResponse.json({ error: "reqId_required" }, { status: 400 });

  const user = await requireUser(req).catch(() => null);
  const email = user?.email || "";
  const cookieGuest =
    (req.headers.get("cookie") || "")
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith("wr_guest="))
      ?.slice(9) || "";
  const guestId = email ? "" : cookieGuest || qGuest;

  // Polls arrive every 3s while waiting — cap abuse without breaking the
  // cadence (60/min is 3x normal). Key by whoever is asking. Fail-open.
  if (!(await rateLimit(`wrstatus:${email || guestId || reqId}`, 60, 60))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const db = adminDb();

  // ---- Room context: from ?room= or from the legacy reqId doc. ----
  let room = qRoom;
  if (!room && reqId) {
    const d = await db.collection(COL.waitingRoom).doc(reqId).get().catch(() => null);
    if (d?.exists) room = (d.data() as WaitingRoomDoc).room || "";
  }
  if (!room) return NextResponse.json({ status: "not_found" }, { status: 404 });

  const identity = email || guestId;

  // ---- IDENTITY-KEYED RESOLUTION (the permanent protocol). ----
  if (identity) {
    const field = email ? "email" : "guestId";
    const snap = await db
      .collection(COL.waitingRoom)
      .where(field, "==", identity)
      .where("room", "==", room)
      .limit(20)
      .get()
      .catch(() => null);

    if (snap && !snap.empty) {
      const docs = snap.docs.map((d) => ({ id: d.id, ref: d.ref, d: d.data() as WaitingRoomDoc }));
      const byNewest = (a: { d: WaitingRoomDoc }, b: { d: WaitingRoomDoc }) =>
        (b.d.requestedAt || 0) - (a.d.requestedAt || 0);

      const admitted = docs.filter((x) => x.d.status === "admitted").sort(byNewest)[0];
      if (admitted) return serveAdmission(req, db, admitted.d, admitted.id, identity, email);
      // Waiting BEFORE denied (the documented priority): a fresh kick/reknock
      // ticket must never be shadowed by an older deny — otherwise a student
      // kicked minutes after a deny sees "Ask again" instead of the camera
      // readmission screen.
      const waiting = docs.filter((x) => x.d.status === "waiting").sort(byNewest)[0];
      if (waiting) {
        // Dead class (verified): stop the poll, show the farewell — a ticket
        // nobody can ever admit is a trap. Unverifiable read => keep waiting.
        const live = await roomLive(db, room);
        if (live === false) {
          console.log(`[wr] ended (room dead) ${identity} room=${room}`);
          return NextResponse.json({
            status: "ended",
            batchId: waiting.d.batchId || "",
            type: waiting.d.type || "guest",
          });
        }
        return NextResponse.json({
          status: "waiting",
          batchId: waiting.d.batchId || "",
          type: waiting.d.type || "guest",
          reason: waiting.d.reason || "",
        });
      }
      const denied = docs.filter((x) => x.d.status === "denied").sort(byNewest)[0];
      if (denied) {
        // Class over (verified)? Then the deny story is over too — farewell.
        const live = await roomLive(db, room);
        if (live === false) {
          console.log(`[wr] ended (room dead, denied) ${identity} room=${room}`);
          return NextResponse.json({
            status: "ended",
            batchId: denied.d.batchId || "",
            type: denied.d.type || "guest",
          });
        }
        return NextResponse.json({
          status: "denied",
          batchId: denied.d.batchId || "",
          type: denied.d.type || "guest",
          reason: denied.d.reason || "",
        });
      }
      // Only ended/other tickets exist — the waiting story is over.
      console.log(`[wr] ended (no open tickets) ${identity} room=${room}`);
      return NextResponse.json({
        status: "ended",
        batchId: docs[0].d.batchId || "",
        type: docs[0].d.type || "guest",
      });
    }
    // No tickets for this identity in this room — nothing to wait on yet.
    return NextResponse.json({ status: "waiting", type: email ? "student" : "guest" });
  }

  // ---- LEGACY PATH: no signed-in user, no guest cookie. A reqId whose doc
  // matches the guestId query param may still poll (read-only). ----
  if (!reqId) return NextResponse.json({ error: "reqId_required" }, { status: 400 });
  const doc = await db.collection(COL.waitingRoom).doc(reqId).get().catch(() => null);
  if (!doc || !doc.exists) return NextResponse.json({ status: "not_found" }, { status: 404 });
  const data = doc.data() as WaitingRoomDoc;
  if (data.guestId && data.guestId !== qGuest) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  if (data.email) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  return NextResponse.json({
    status: data.status,
    batchId: data.batchId || "",
    type: data.type || "guest",
    reason: data.reason || "",
  });
}

/**
 * Serve an admitted ticket: hand over the stored token once, then re-mint on
 * later polls (page reloads, resumed tabs) — the host's approval stands for
 * the whole class. Guards: class must be live; an OPEN camera/host kick
 * ticket overrides an older admission (only camera-on or a fresh admit wins).
 */
async function serveAdmission(
  req: Request,
  db: ReturnType<typeof adminDb>,
  data: WaitingRoomDoc,
  ticketId: string,
  identity: string,
  email: string
) {
  const role = data.role === "student" ? "student" : data.type === "student" ? "student" : "guest";
  // Room policy snapshot — EVERY entry after the host's is muted (startMuted),
  // and the client needs flags/badge state. Without this the guest's client
  // ran with no flags: mic on, unmute-gate open, recording badge missing.
  const rd = await db.collection(COL.rooms).doc(data.room).get().catch(() => null);
  const roomData: RoomDoc | null = rd?.exists ? (rd.data() as RoomDoc) : null;
  const liveTop = await roomLive(db, data.room);
  if (liveTop === false) {
    console.log(`[wr] ended (admit, room dead) ${identity} room=${data.room}`);
    return NextResponse.json({
      status: "ended",
      batchId: data.batchId || "",
      type: data.type || "guest",
    });
  }
  const batch = data.batchId ? await getBatchById(data.batchId).catch(() => null) : null;
  let token = data.token || "";

  if (!token) {
    const live = liveTop;
    if (live === null) {
      // Liveness unverifiable right now — answer waiting (fail-safe rule);
      // the next poll re-mints once the read succeeds. Never "ended".
      console.log(`[wr] re-mint deferred, room unreadable: ${identity}`);
      return NextResponse.json({
        status: "waiting",
        batchId: data.batchId || "",
        type: data.type || "guest",
        reason: data.reason || "",
      });
    }
    const kickField = email ? "email" : "guestId";
    const openKick = await db
      .collection(COL.waitingRoom)
      .where(kickField, "==", identity)
      .where("room", "==", data.room)
      .where("reason", "in", ["camera_off", "host_removed"])
      .limit(10)
      .get()
      .catch(() => null);
    const openKickDoc = openKick?.docs.find(
      (d) =>
        d.id !== ticketId &&
        ["waiting", "denied"].includes((d.data() as WaitingRoomDoc).status || "")
    );
    if (openKickDoc) {
      // An OPEN kick ticket outranks the old admission: no free re-entry
      // token. Route to the screen the kick actually calls for — the camera
      // readmission armer for camera_off, ask-again for host removal —
      // not "class ended" (the class may be in full swing).
      const kd = openKickDoc.data() as WaitingRoomDoc;
      console.log(`[wr] re-mint refused, open kick: ${identity} reason=${kd.reason}`);
      if (kd.reason === "camera_off") {
        return NextResponse.json({
          status: "waiting",
          batchId: kd.batchId || "",
          type: "student",
          reason: "camera_off",
        });
      }
      return NextResponse.json({
        status: "denied",
        batchId: kd.batchId || "",
        type: kd.type || "guest",
        reason: kd.reason || "host_removed",
      });
    }
    const canShare =
      roomData?.allowShare === true || (roomData?.shareOk?.includes(identity) ?? false);
    const canUnmute =
      roomData?.allowUnmute === true || (roomData?.unmuteOk?.includes(identity) ?? false);
    token = await createToken({
      identity,
      name: data.name || "",
      room: data.room,
      role,
      canShare,
      canUnmute,
      metadata: { batchId: data.batchId || "", role, email: data.email || "" },
    });
    console.log(`[wr] re-mint ${identity} role=${role} room=${data.room}`);
  }

  // Server-side handoff: token into a Redis session + HttpOnly cookie —
  // plus the legacy raw-token path that guest entry relies on.
  const sid = await createSession({
    identity,
    room: data.room,
    role,
    token,
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    name: data.name || "",
    snapshot: {
      batchName: batch?.name || "",
      classCode: batch?.classCode || "",
      canShare: roomData?.allowShare === true,
      startMuted: true, // every non-host entry is muted — guests included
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
  await indexSession(data.room, identity, sid).catch(() => {});
  await db.collection(COL.waitingRoom).doc(ticketId).update({ token: "" }).catch(() => {});
  const out = NextResponse.json({
    status: "admitted",
    room: data.room,
    role,
    identity,
    name: data.name,
    token, // legacy handoff — guest fallback entry
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
  });
  out.cookies.set(SESSION_COOKIE, sid, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    ...(process.env.NEXT_PUBLIC_APP_URL?.startsWith("https") ? { secure: true } : {}),
    maxAge: 6 * 60 * 60,
  });
  return out;
}
