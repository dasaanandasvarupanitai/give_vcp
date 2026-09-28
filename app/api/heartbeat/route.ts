import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { rateLimit } from "@/lib/rate-limit";
import { COL } from "@/lib/types";

/** POST /api/heartbeat { room } — client calls every 30s while connected. */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  // Normal cadence is 2/min; 10/min absorbs retries without allowing a
  // lastSeen-spam loop (fail-open if Redis is down).
  if (!(await rateLimit(`hb:${user.email}`, 10, 60))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }
  let body: { room?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const room = String(body.room || "").trim();
  if (!room || room.length > 200) return NextResponse.json({ error: "room_required" }, { status: 400 });
  await adminDb()
    .collection(COL.activeSessions)
    .doc(user.email)
    .set(
      { email: user.email, room, name: user.name, lastSeen: Date.now() },
      { merge: true }
    );
  return NextResponse.json({ ok: true });
}
