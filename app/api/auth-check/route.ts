import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { currentRoomForBatch, findUserByEmail, hasActiveEnrollment } from "@/lib/portal";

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
    return NextResponse.json({ status: "signed_out" }, { status: 401 });
  }

  let body: { batchId?: string; room?: string } = {};
  try {
    body = await req.json();
  } catch {
    /* empty body is fine */
  }
  const batchId = (body.batchId || "").trim();

  // The batch's currently live room, so /join?batch=X lands in the right place.
  const currentRoom = await currentRoomForBatch(batchId);

  // Hosts bypass batch checks entirely.
  if (await isHost(user.email, user.uid)) {
    return NextResponse.json({
      status: "host",
      email: user.email,
      name: user.name,
      currentRoom,
    });
  }

  if (!batchId) {
    return NextResponse.json({
      status: "guest",
      reason: "no_batch",
      email: user.email,
      name: user.name,
      currentRoom,
    });
  }

  // Portal identity: email → users/{uid} → active enrollment.
  const portalUser = await findUserByEmail(user.email);
  const enrolled = portalUser
    ? await hasActiveEnrollment(portalUser.id, batchId)
    : false;

  if (!enrolled) {
    return NextResponse.json({
      status: "guest",
      reason: "not_in_batch",
      email: user.email,
      name: user.name,
      currentRoom,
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
  });
}
