import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { createToken } from "@/lib/livekit";
import { wrPublish } from "@/lib/realtime";
import { createSession, indexSession, SESSION_COOKIE } from "@/lib/room-sessions";
import { clearKickBlock } from "@/lib/kick-block";
import { settleKick } from "@/lib/cam-stats";
import { isEnrolledCached } from "@/lib/roster-cache";
import { COL, type WaitingRoomDoc } from "@/lib/types";

/**
 * POST /api/waiting-room/camera { reqId }
 * The kicked student turned their camera back on from the waiting screen.
 * Server verifies the ticket belongs to them, then AUTO-ADMITS: mints a
 * full student token and publishes the decision over Redis pub/sub, so the
 * student is back in class in under a second — no host click needed.
 * Integrity: a hacked client could CLAIM the camera is on, but the camera
 * cron re-enforces the rule in class — lie and you are kicked again.
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: { reqId?: string; room?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const reqId = (body.reqId || "").trim();
  const roomParam = (body.room || "").trim();

  // Identity-first resolution: the NEWEST open camera_off ticket for this
  // student + room. The waiter may be holding a stale reqId from an older
  // kick — that must never block the auto-return (same protocol as the
  // status route: the server resolves by identity, not by ticket id).
  let ticket: { id: string; data: WaitingRoomDoc } | null = null;
  const db = adminDb();
  if (roomParam) {
    const snap = await db
      .collection(COL.waitingRoom)
      .where("email", "==", user.email)
      .where("room", "==", roomParam)
      .where("reason", "==", "camera_off")
      .where("status", "==", "waiting")
      .limit(5)
      .get()
      .catch(() => null);
    const newest = snap && !snap.empty
      ? snap.docs.sort(
          (a, b) =>
            ((b.data() as WaitingRoomDoc).requestedAt || 0) -
            ((a.data() as WaitingRoomDoc).requestedAt || 0)
        )[0]
      : null;
    if (newest) ticket = { id: newest.id, data: newest.data() as WaitingRoomDoc };
  }
  if (!ticket && reqId) {
    const doc = await db.collection(COL.waitingRoom).doc(reqId).get().catch(() => null);
    if (doc && doc.exists) {
      const d = doc.data() as WaitingRoomDoc;
      if (d.email === user.email && d.reason === "camera_off" && d.status === "waiting") {
        ticket = { id: doc.id, data: d };
      }
    }
  }
  if (!ticket) return NextResponse.json({ error: "not_admissible" }, { status: 409 });
  const data = ticket.data;
  const ticketId = ticket.id;

  const rd = await db.collection(COL.rooms).doc(data.room).get().catch(() => null);
  const roomData = rd?.exists ? (rd.data() as { batchId?: string; isLive?: boolean; allowShare?: boolean; allowUnmute?: boolean; shareOk?: string[]; unmuteOk?: string[]; hostEmail?: string; subhosts?: string[]; guests?: string[]; pinned_speakers?: string[]; recording?: { active?: boolean }; autoMute?: boolean }) : null;
  if (!roomData || roomData.isLive !== true) {
    return NextResponse.json({ error: "class_ended" }, { status: 403 });
  }
  const effBatch = roomData.batchId || data.batchId || "";
  if (effBatch && !(await isEnrolledCached(user.email, user.uid, effBatch))) {
    return NextResponse.json({ error: "not_enrolled" }, { status: 403 });
  }
  const hostRemoved = await db
    .collection(COL.waitingRoom)
    .where("email", "==", user.email)
    .where("room", "==", data.room)
    .where("reason", "==", "host_removed")
    .limit(5)
    .get()
    .catch(() => null);
  if (hostRemoved?.docs.some((d) => ["waiting", "denied"].includes((d.data() as WaitingRoomDoc).status || ""))) {
    return NextResponse.json({ error: "host_removed" }, { status: 403 });
  }
  const canShare =
    roomData.allowShare === true || (roomData.shareOk?.includes(user.email) ?? false);
  const canUnmute =
    roomData.allowUnmute === true || (roomData.unmuteOk?.includes(user.email) ?? false);

  const token = await createToken({
    identity: user.email,
    name: data.name || user.name,
    room: data.room,
    role: "student",
    canShare,
    canUnmute,
    metadata: { batchId: data.batchId || "", role: "student", email: user.email },
  });
  const sid = await createSession({
    identity: user.email,
    room: data.room,
    role: "student",
    token,
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    name: data.name || user.name,
    snapshot: {
      batchId: data.batchId || "",
      startMuted: true,
      canShare,
      hostEmail: roomData.hostEmail || "",
      subhosts: roomData.subhosts || [],
      guests: roomData.guests || [],
      shareOk: roomData.shareOk || [],
      spotlight: roomData.pinned_speakers || [],
      recordingActive: roomData.recording?.active || false,
      flags: {
        autoMute: roomData.autoMute === true,
        allowUnmute: roomData.allowUnmute === true,
        allowShare: roomData.allowShare === true,
      },
    },
  });
  await indexSession(data.room, user.email, sid).catch(() => {});
  await db.collection(COL.waitingRoom).doc(ticketId).update({ status: "admitted", token, role: "student", cameraOn: true });
  wrPublish(`wr:${ticketId}`, "changed");
  // Lift the cron denylist and close the kicked-time clock — they're back.
  await clearKickBlock(data.room, user.email);
  await settleKick(data.room, user.email);
  console.log(`[waiting-room] auto-readmitted ${user.email} to ${data.room} (camera back on)`);
  const out = NextResponse.json({ ok: true });
  out.cookies.set(SESSION_COOKIE, sid, {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    ...(process.env.NEXT_PUBLIC_APP_URL?.startsWith("https") ? { secure: true } : {}),
    maxAge: 6 * 60 * 60,
  });
  return out;
}
