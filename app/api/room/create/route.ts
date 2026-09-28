import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { warmRoster } from "@/lib/roster-cache";
import { kvDel } from "@/lib/kv";
import { refreshAdminSnapshot } from "@/lib/portal";
import { requireUser } from "@/lib/api-auth";
import { COL } from "@/lib/types";

/**
 * POST /api/room/create { batchId?, name? }  (host only)
 * "Start Instant Class": creates a Rooms doc and returns a permanent link
 * for that room. The Rooms registry alone maps batch → live room; portal
 * batch docs are never written.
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

  const suffix = Date.now().toString(36);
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

  // The admin console serves a cached snapshot — refresh it NOW so the
  // batch card flips to "Join class" immediately, not on the next TTL expiry.
  await refreshAdminSnapshot().catch((e) => console.error("[room/create] snapshot refresh failed:", e));

  const appUrl = process.env.NEXT_PUBLIC_APP_URL || "";
  return NextResponse.json({
    roomName,
    link: `${appUrl}/join?room=${roomName}&batch=${encodeURIComponent(batchId)}`,
  });
}
