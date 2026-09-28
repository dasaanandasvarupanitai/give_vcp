import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { createToken } from "@/lib/livekit";
import { wrPublish } from "@/lib/realtime";
import { createSession, indexSession, SESSION_COOKIE } from "@/lib/room-sessions";
import { clearKickBlock } from "@/lib/kick-block";
import { settleKick } from "@/lib/cam-stats";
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

  let body: { reqId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const reqId = (body.reqId || "").trim();
  if (!reqId) return NextResponse.json({ error: "reqId_required" }, { status: 400 });

  const ref = adminDb().collection(COL.waitingRoom).doc(reqId);
  const doc = await ref.get().catch(() => null);
  if (!doc || !doc.exists) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const data = doc.data() as WaitingRoomDoc;
  if (data.email !== user.email) return NextResponse.json({ error: "forbidden" }, { status: 403 });
  if (data.reason !== "camera_off" || data.status !== "waiting") {
    return NextResponse.json({ error: "not_admissible" }, { status: 409 });
  }

  const token = await createToken({
    identity: user.email,
    name: data.name || user.name,
    room: data.room,
    role: "student",
    metadata: { batchId: data.batchId || "", role: "student", email: user.email },
  });
  const sid = await createSession({
    identity: user.email,
    room: data.room,
    role: "student",
    token,
    url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    name: data.name || user.name,
    snapshot: { batchId: data.batchId || "", startMuted: true },
  });
  await indexSession(data.room, user.email, sid).catch(() => {});
  await ref.update({ status: "admitted", token, role: "student", cameraOn: true });
  wrPublish(`wr:${reqId}`, "changed");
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
