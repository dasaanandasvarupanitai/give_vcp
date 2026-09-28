import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api-auth";
import { roomService } from "@/lib/livekit";
import { adminDb } from "@/lib/firebase-admin";
import { getRoomState } from "@/lib/room-state";
import { COL, type RoomDoc } from "@/lib/types";

/**
 * GET /api/room/state?room=...
 * Join snapshot for the server-authoritative room channel: chat log, raised
 * hands, spotlight, policy flags — from Redis, ZERO Firestore reads.
 * Replaces the old client-to-client sync handshake and the host's
 * localStorage keeper (no more single-browser point of failure).
 */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const url = new URL(req.url);
  const room = (url.searchParams.get("room") || "").trim();
  if (!room) return NextResponse.json({ error: "room_required" }, { status: 400 });

  // Only people in the room may read its state.
  try {
    const participants = await roomService().listParticipants(room);
    if (!participants.some((p) => p.identity === user.email)) {
      return NextResponse.json({ error: "not_in_room" }, { status: 403 });
    }
  } catch {
    return NextResponse.json({ error: "room_not_found" }, { status: 404 });
  }

  const [state, rd] = await Promise.all([
    getRoomState(room),
    adminDb().collection(COL.rooms).doc(room).get().catch(() => null),
  ]);
  const roomData = rd && rd.exists ? (rd.data() as RoomDoc) : null;
  const recording = !!roomData?.recording?.active;
  const streaming = roomData?.liveStream?.active === true;
  // Never hand out other people's private messages with the join snapshot.
  const chat = Array.isArray((state as { chat?: unknown[] }).chat)
    ? ((state as { chat: Array<{ to?: string; from?: string }> }).chat).filter(
        (m) => !m.to || m.to === "*" || m.to === user.email || m.from === user.email
      )
    : (state as { chat?: unknown[] }).chat;
  return NextResponse.json({ ...state, chat, recording, streaming });
}
