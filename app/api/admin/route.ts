import { NextResponse } from "next/server";
import { isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { activeBatches, batchRoster, currentRoomForBatch } from "@/lib/portal";
import { COL } from "@/lib/types";
import { adminDb } from "@/lib/firebase-admin";

/**
 * Host-only view over the PORTAL's own data (single source of truth, never
 * written by this app). Batches and rosters are managed in the student portal;
 * this endpoint only reads them.
 *
 * GET                /api/admin  → active portal batches (+ live rooms)
 * GET ?batch=<id>                → active enrollments for that batch
 */
export async function GET(req: Request) {
  console.log("[admin] request received");
  const user = await requireUser(req);
  if (!user) {
    console.log("[admin] 401 — no/invalid token");
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  if (!(await isHost(user.email, user.uid))) {
    console.log(`[admin] 403 — not staff: ${user.email}`);
    return NextResponse.json({ error: "host_only" }, { status: 403 });
  }

  const url = new URL(req.url);
  const batchFilter = (url.searchParams.get("batch") || "").trim();

  console.log(`[admin] GET by ${user.email} (uid=${user.uid}) filter=${batchFilter || "-"}`);

  if (batchFilter) {
    return NextResponse.json({ students: await batchRoster(batchFilter) });
  }

  const [batches, rooms] = await Promise.all([
    activeBatches(),
    adminDb().collection(COL.rooms).where("isLive", "==", true).get(),
  ]);

  // currentRoom comes from the app's Rooms registry, matched onto portal batches.
  const liveByBatch = new Map<string, string>();
  rooms.docs.forEach((d) => {
    const r = d.data() as { batchId?: string; roomName?: string };
    if (r.batchId && r.roomName) liveByBatch.set(r.batchId, r.roomName);
  });
  console.log(`[admin] serving batches=${batches.length} liveRooms=${rooms.docs.length}`);

  return NextResponse.json({
    batches: batches.map((b) => ({ ...b, currentRoom: liveByBatch.get(b.batchId) || "" })),
    liveRooms: rooms.docs.map((d) => d.data()),
  });
}