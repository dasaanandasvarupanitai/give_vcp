import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";

/**
 * POST /api/class/archive { room, batchId?, chat: ChatMsg[] }
 * Host-only. Called ONCE when the class ends: stores the chat transcript
 * as a single Firestore document (one write — no per-message writes).
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await isHost(user.email, user.uid))) {
    return NextResponse.json({ error: "host_only" }, { status: 403 });
  }

  let body: { room?: string; batchId?: string; chat?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const room = (body.room || "").trim();
  if (!room) return NextResponse.json({ error: "room_required" }, { status: 400 });

  const chat = Array.isArray(body.chat) ? body.chat.slice(0, 2000) : [];
  await adminDb().collection("ClassArchive").doc(room).set(
    {
      room,
      batchId: (body.batchId || "").trim(),
      archivedBy: user.email,
      endedAt: Date.now(),
      messageCount: chat.length,
      chat,
    },
    { merge: true }
  );
  return NextResponse.json({ ok: true, archived: chat.length });
}
