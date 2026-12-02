import { NextResponse } from "next/server";
import { randomBytes } from "crypto";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { warmRoster } from "@/lib/roster-cache";
import { kvDel } from "@/lib/kv";
import { refreshAdminSnapshot } from "@/lib/portal";
import { requireUser } from "@/lib/api-auth";
import { roomService } from "@/lib/livekit";
import { COL } from "@/lib/types";

/**
 * POST /api/room/create { batchId?, name? }  (host only)
 * "Start Class": creates a fresh Rooms doc with a non-repeating, unguessable
 * roomName and returns that meeting's unique join link.
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await isHost(user.email, user.uid))) {
    return NextResponse.json({ error: "host_only" }, { status: 403 });
  }

  let body: { batchId?: string; name?: string } = {};
  try {
    body = await req.json();
  } catch {
    /* optional body */
  }

  const batchId = (body.batchId || "").trim();
  // Pre-warm the server-side roster cache for this batch (loaded once, used for all joins).
  void warmRoster(batchId);
  void kvDel(`batchroom:${batchId}`);
  if (batchId) {
    const batchDoc = await adminDb().collection(COL.portalBatches).doc(batchId).get();
    if (!batchDoc.exists) {
      return NextResponse.json({ error: "batch_not_found" }, { status: 404 });
    }
  }

  const suffix = `${Date.now().toString(36)}_${randomBytes(4).toString("hex")}`;
  const roomName = batchId
    ? `batch_${batchId.replace(/[^a-zA-Z0-9_-]/g, "")}_${suffix}`
    : `instant_${suffix}`;

  await adminDb()
    .collection(COL.rooms)
    .doc(roomName)
    .set({
      roomName,
      batchId,
      hostEmail: user.email,
      isLive: true,
      createdAt: Date.now(),
      pinned_speakers: [],
      subhosts: [],
    });

  // Explicitly create the media room on LiveKit (auto_create is disabled so
  // only host-created rooms can ever exist on the media server).
  await roomService()
    .createRoom({ name: roomName, emptyTimeout: 1800, departureTimeout: 1800 })
    .catch((e: unknown) => {
      console.warn(`[room/create] LiveKit createRoom ${roomName}:`, e);
    });

  // The admin console serves a cached snapshot — refresh it NOW so the
  // batch card flips to "Join class" immediately, not on the next TTL expiry.
  await refreshAdminSnapshot().catch((e) => console.error("[room/create] snapshot refresh failed:", e));

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "";
  return NextResponse.json({
    roomName,
    link: `${appUrl}/join?room=${encodeURIComponent(roomName)}`,
  });
}
