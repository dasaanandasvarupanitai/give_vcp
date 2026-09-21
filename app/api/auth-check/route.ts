import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { currentRoomForBatch, findUserByEmail, hasActiveEnrollment } from "@/lib/portal";
import { COL } from "@/lib/types";

/**
 * POST /api/auth-check  { batchId? , room? }
 * Silent handoff: browser sends its Firebase ID token (Google session shared
 * with the existing portal). Server answers who you are for this batch:
 *   host   — portal teacher (users/{uid}.role == "teacher"; Hosts_Admins fallback)
 *   student— active enrollment for this batch (portal `enrollments`)
 *   guest  — everyone else (routed to the "Others" waiting room)
 */
export async function POST(req: Request) {
  const t0 = Date.now();
  const user = await requireUser(req);
  if (!user) {
    console.log("[auth-check] 401 — no valid token");
    return NextResponse.json({ status: "signed_out" }, { status: 401 });
  }

  let body: { batchId?: string; room?: string } = {};
  try {
    body = await req.json();
  } catch {
    /* empty body is fine */
  }
  const batchId = (body.batchId || "").trim();
  const roomParam = (body.room || "").trim();

  // Room links (?room=X) carry no batch param — resolve it from the Rooms
  // doc so an enrolled student is NEVER misfiled as a guest.
  let effBatch = batchId;
  if (!effBatch && roomParam) {
    const rd = await adminDb().collection(COL.rooms).doc(roomParam).get().catch(() => null);
    effBatch = rd?.exists ? (rd.data() as { batchId?: string }).batchId || "" : "";
    if (effBatch) console.log(`[auth-check] room->batch ${roomParam} => ${effBatch}`);
  }

  // The batch's currently live room, so /join?batch=X lands in the right place.
  const currentRoom = await currentRoomForBatch(effBatch);

  // Hosts bypass batch checks entirely.
  if (await isHost(user.email, user.uid)) {
    return NextResponse.json({
      status: "host",
      email: user.email,
      name: user.name,
      currentRoom,
      batchId: effBatch,
    });
  }

  if (!effBatch) {
    return NextResponse.json({
      status: "guest",
      reason: "no_batch",
      email: user.email,
      name: user.name,
      currentRoom,
      batchId: effBatch,
    });
  }

  // Portal identity: email → users/{uid} → active enrollment.
  const portalUser = await findUserByEmail(user.email);
  const enrolled = portalUser
    ? await hasActiveEnrollment(portalUser.id, effBatch)
    : false;

  if (!enrolled) {
    return NextResponse.json({
      status: "guest",
      reason: "not_in_batch",
      email: user.email,
      name: user.name,
      currentRoom,
      batchId: effBatch,
    });
  }

  const portalName = portalUser
    ? (portalUser.data() as { name?: string }).name || ""
    : "";

    console.log(`[auth-check] ${user.email} in ${Date.now() - t0}ms`);
  return NextResponse.json({
    status: "student",
    email: user.email,
    name: portalName || user.name,
    currentRoom,
    batchId: effBatch,
  });
}
