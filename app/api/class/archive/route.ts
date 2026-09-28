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
  // Validate every row: Firestore rejects the WHOLE write on one undefined
  // field, and unbounded strings can blow the 1 MiB doc cap.
  const clean = JSON.parse(
    JSON.stringify(
      chat.filter(
        (m) =>
          m &&
          typeof m === "object" &&
          typeof (m as { text?: unknown }).text === "string" &&
          typeof (m as { from?: unknown }).from === "string"
      )
    )
  ).map((m: Record<string, unknown>) => ({
    ...m,
    text: String(m.text).slice(0, 2000),
    from: String(m.from).slice(0, 120),
  }));
  if (JSON.stringify(clean).length > 900_000) {
    return NextResponse.json({ error: "chat_too_large" }, { status: 413 });
  }
  try {
    await adminDb().collection("ClassArchive").doc(room).set(
      {
        room,
        batchId: (body.batchId || "").trim(),
        archivedBy: user.email,
        endedAt: Date.now(),
        messageCount: clean.length,
        chat: clean,
      },
      { merge: true }
    );
  } catch (e) {
    console.error(`[class/archive] write failed for ${room}:`, e);
    return NextResponse.json({ error: "archive_write_failed" }, { status: 500 });
  }
  return NextResponse.json({ ok: true, archived: clean.length });
}
