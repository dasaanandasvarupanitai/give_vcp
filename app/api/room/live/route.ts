import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { COL, type RoomDoc } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * GET /api/room/live?room=...
 * Lightweight liveness check used by clients on reconnect/pageshow/self-leave
 * so an ended class NEVER stays visible or rejoins via browser back/bfcache.
 */
export async function GET(req: Request) {
  const room = (new URL(req.url).searchParams.get("room") || "").trim();
  if (!room) return NextResponse.json({ live: false }, { status: 400 });
  try {
    const rd = await adminDb().collection(COL.rooms).doc(room).get();
    const live = !!(rd.exists && (rd.data() as RoomDoc).isLive === true);
    return NextResponse.json(
      { live },
      { headers: { "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0" } }
    );
  } catch {
    // Transient network error: don't falsely report dead.
    return NextResponse.json({ live: null }, { status: 503 });
  }
}
