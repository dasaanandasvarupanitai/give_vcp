import { NextResponse } from "next/server";
import { randomUUID } from "crypto";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { notifyWaitingRoomChange } from "@/lib/waiting-room-events";
import { COL, type WaitingRoomDoc } from "@/lib/types";

/**
 * POST /api/waiting-room/request { room, batchId?, name? }
 * Guests (no Google session / not in batch) and readmission-pending students
 * land here. Creates a WaitingRoom doc and returns a reqId for polling.
 */
export async function POST(req: Request) {
  const user = await requireUser(req); // optional — guests have no session
  let body: { room?: string; batchId?: string; name?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const room = (body.room || "").trim();
  if (!room) return NextResponse.json({ error: "room_required" }, { status: 400 });

  const name = (body.name || user?.name || "Guest").toString().slice(0, 60);
  const email = user?.email || "";
  const guestId = email ? "" : `guest_${randomUUID().slice(0, 8)}`;

  // If any ticket is already pending for this email+room, reuse it (double
  // knocks and reloads must not create duplicates).
  if (email) {
    const existing = await adminDb()
      .collection(COL.waitingRoom)
      .where("email", "==", email)
      .where("room", "==", room)
      .where("status", "==", "waiting")
      .limit(1)
      .get();
    if (!existing.empty) {
      const d = existing.docs[0].data() as WaitingRoomDoc;
      return NextResponse.json({ reqId: existing.docs[0].id, type: d.reason === "camera_off" ? "student" : "guest" });
    }
  }

  // Firestore rejects explicit `undefined` values — omit empty fields entirely
  // (signed-in students have no guestId; guests have no email).
  const doc: WaitingRoomDoc = {
    type: "guest",
    ...(email ? { email } : {}),
    ...(guestId ? { guestId } : {}),
    name,
    batchId: (body.batchId || "").trim(),
    room,
    reason: email ? "not_in_batch" : "no_account",
    status: "waiting",
    requestedAt: Date.now(),
  };
  const ref = await adminDb().collection(COL.waitingRoom).add(doc);
  notifyWaitingRoomChange(room); // instant push to the host's SSE stream
  return NextResponse.json({ reqId: ref.id, type: doc.type, guestId });
}
