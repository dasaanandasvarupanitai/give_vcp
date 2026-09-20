import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { COL } from "@/lib/types";

/** POST /api/heartbeat { room } — client calls every 30s while connected. */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let body: { room?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  if (!body.room) return NextResponse.json({ error: "room_required" }, { status: 400 });
  await adminDb()
    .collection(COL.activeSessions)
    .doc(user.email)
    .set(
      { email: user.email, room: body.room, name: user.name, lastSeen: Date.now() },
      { merge: true }
    );
  return NextResponse.json({ ok: true });
}
