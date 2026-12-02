import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { findUserByEmail, currentRoomForBatch } from "@/lib/portal";
import { isEnrolledCached } from "@/lib/roster-cache";
import { rateLimit } from "@/lib/rate-limit";
import { notifyWaitingRoomChange } from "@/lib/waiting-room-events";
import { COL, type WaitingRoomDoc } from "@/lib/types";

/**
 * POST /api/waiting-room/request { room?, batchId?, name? }
 * Guests (no Google session / not in batch) and readmission-pending students
 * land here. Creates a WaitingRoom doc and returns a reqId for polling.
 * A batch link carries no room — the batch's live room is resolved here, so
 * a session-less guest can knock straight from a ?batch= share link.
 */
export async function POST(req: Request) {
  const user = await requireUser(req); // optional — guests have no session
  let body: { room?: string; batchId?: string; name?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const bodyBatch = (body.batchId || "").trim();
  let room = (body.room || "").trim();
  if (!room && bodyBatch) {
    room = await currentRoomForBatch(bodyBatch);
  }
  if (!room) {
    return NextResponse.json(
      bodyBatch
        ? { error: "no_live_class", detail: "No class is live for this batch right now." }
        : { error: "room_required" },
      { status: bodyBatch ? 403 : 400 }
    );
  }

  // Flood guard: 5 knocks / min per identity (email, or IP for anonymous
  // guests). Fail-open by design.
  const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || "unknown";
  if (!(await rateLimit(`knock:${user?.email || ip}`, 5, 60))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const name = (body.name || user?.name || "Guest").toString().slice(0, 60);
  const email = user?.email || "";
  // Anonymous guests: reuse the ticket via a cookie so reloads don't flood
  // the host's waiting list with fresh tickets (5/min/IP becomes ~1/visit).
  const cookies = req.headers.get("cookie") || "";
  const prevGuestId = cookies
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith("wr_guest="))
    ?.slice(9);
  const guestId = email ? "" : prevGuestId || `guest_${randomUUID().slice(0, 8)}`;
  const db = adminDb();

  // No knocking on dead classes — a ticket nobody can ever admit is a trap.
  const roomDoc = await db.collection(COL.rooms).doc(room).get().catch(() => null);
  const roomData = roomDoc?.exists
    ? (roomDoc.data() as { batchId?: string; isLive?: boolean })
    : null;
  if (!roomData || roomData.isLive === false) {
    return NextResponse.json(
      { error: "no_live_class", detail: "No class is live right now." },
      { status: 403 }
    );
  }

  // If any ticket is already pending for this email+room, reuse it (double
  // knocks and reloads must not create duplicates).
  if (email) {
    const existing = await db
      .collection(COL.waitingRoom)
      .where("email", "==", email)
      .where("room", "==", room)
      .where("status", "==", "waiting")
      .limit(1)
      .get();
    if (!existing.empty) {
      const d = existing.docs[0].data() as WaitingRoomDoc;
      return NextResponse.json({ reqId: existing.docs[0].id, type: d.type || (d.reason === "camera_off" ? "student" : "guest"), room });
    }
    // Already admitted earlier in this class (page re-opened): resume that
    // ticket — the status route re-mints the entry token, so one Admit means
    // entry forever within this class, refreshes included.
    const adm = await db
      .collection(COL.waitingRoom)
      .where("email", "==", email)
      .where("room", "==", room)
      .where("status", "==", "admitted")
      .limit(5)
      .get();
    if (!adm.empty) {
      const newest = adm.docs.reduce((a, b) =>
        ((b.data() as WaitingRoomDoc).requestedAt || 0) >
        ((a.data() as WaitingRoomDoc).requestedAt || 0) ? b : a
      );
      const d = newest.data() as WaitingRoomDoc;
      console.log(`[wr] resume admitted ${email} ticket=${newest.id}`);
      return NextResponse.json({
        reqId: newest.id,
        type: d.type || (d.reason === "camera_off" ? "student" : "guest"),
        room,
        resumed: true,
      });
    }
  }

  // "Ask again" from a kicked STUDENT: re-queue a readmission request the host
  // can admit. The enrolled backstop below must not bounce them — without this
  // branch the button looped back to the same dead screen doing nothing.
  let reknockReason = "";
  if (email) {
    const kicks = await db
      .collection(COL.waitingRoom)
      .where("email", "==", email)
      .where("room", "==", room)
      .where("reason", "in", ["camera_off", "host_removed"])
      .limit(5)
      .get();
    const openKick = kicks.docs.find((d) => {
      const st = (d.data() as WaitingRoomDoc).status;
      return st === "waiting" || st === "denied";
    });
    if (openKick) {
      reknockReason = (openKick.data() as WaitingRoomDoc).reason === "host_removed" ? "host_removed" : "camera_off";
      console.log(`[wr] reknock ${email} room=${room} reason=${reknockReason}`);
    }
  }

  // Backstop: an enrolled student must NEVER land in the guest queue. If the
  // roster says they belong to this room's batch, send them to the token flow.
  if (email && !reknockReason && roomData.batchId) {
    const portalUser = await findUserByEmail(email);
    const enrolled = await isEnrolledCached(email, portalUser?.id || "", roomData.batchId);
    if (enrolled) {
      console.log(`[wr] enrolled backstop ${email} batch=${roomData.batchId}`);
      return NextResponse.json(
        { error: "already_enrolled", batchId: roomData.batchId },
        { status: 409 }
      );
    }
  }

  // Firestore rejects explicit `undefined` values — omit empty fields entirely
  // (signed-in students have no guestId; guests have no email).
  const doc: WaitingRoomDoc = {
    type: reknockReason ? "student" : "guest",
    ...(email ? { email } : {}),
    ...(guestId ? { guestId } : {}),
    name,
    batchId: (body.batchId || roomData.batchId || "").trim(),
    room,
    reason: reknockReason || (email ? "not_in_batch" : "no_account"),
    status: "waiting",
    requestedAt: Date.now(),
  };
  // Returning guests with a live ticket: reuse instead of stacking duplicates.
  if (!email && guestId) {
    // Refreshed AFTER the host admitted them — resume the admitted ticket
    // (the status route re-mints entry). Without this, a guest who reloads
    // post-admit gets stuck knocking forever as a "new" guest.
    const adm = await db
      .collection(COL.waitingRoom)
      .where("guestId", "==", guestId)
      .where("room", "==", room)
      .where("status", "==", "admitted")
      .limit(5)
      .get()
      .catch(() => null);
    if (adm && !adm.empty) {
      const newest = adm.docs.reduce((a, b) =>
        ((b.data() as WaitingRoomDoc).requestedAt || 0) > ((a.data() as WaitingRoomDoc).requestedAt || 0) ? b : a
      );
      console.log(`[wr] guest resume admitted ${guestId} ticket=${newest.id}`);
      const res = NextResponse.json({ reqId: newest.id, type: "guest", guestId, room, resumed: true });
      res.cookies.set("wr_guest", guestId, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 24 * 60 * 60 });
      return res;
    }
    const dup = await db
      .collection(COL.waitingRoom)
      .where("guestId", "==", guestId)
      .where("room", "==", room)
      .where("status", "==", "waiting")
      .limit(1)
      .get()
      .catch(() => null);
    if (dup && !dup.empty) {
      const res = NextResponse.json({ reqId: dup.docs[0].id, type: "guest", guestId, room });
      res.cookies.set("wr_guest", guestId, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 24 * 60 * 60 });
      return res;
    }
  }
  const ref = await db.collection(COL.waitingRoom).add(doc);
  console.log(`[wr] KNOCK create reqId=${ref.id} identity=${email || guestId} room=${room} reason=${doc.reason} name="${name}"`);
  notifyWaitingRoomChange(room); // instant push to the host's SSE stream
  const res = NextResponse.json({ reqId: ref.id, type: doc.type, guestId, room });
  if (guestId) {
    res.cookies.set("wr_guest", guestId, { httpOnly: true, sameSite: "lax", path: "/", maxAge: 24 * 60 * 60 });
  }
  return res;
}
