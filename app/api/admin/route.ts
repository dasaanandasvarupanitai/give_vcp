import { NextResponse } from "next/server";
import { isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { batchRoster, loadAdminSnapshot } from "@/lib/portal";
import { kvWrap } from "@/lib/kv";
import { COL } from "@/lib/types";
import { adminDb } from "@/lib/firebase-admin";

/**
 * Host-only view over the PORTAL's own data (single source of truth, never
 * written by this app). Batch/roster data is READ FROM THE SERVER'S COPY:
 * a 30-minute server job refreshes it into Redis — page loads NEVER touch
 * Firestore. Portal-side edits appear within 30 minutes.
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
    const students = await kvWrap(`admin:roster:${batchFilter}`, 1800, () => batchRoster(batchFilter));
    return NextResponse.json({ students });
  }

  const { batches, liveRooms } = await kvWrap("admin:snapshot", 1800, loadAdminSnapshot);
  console.log(`[admin] serving batches=${batches.length} liveRooms=${liveRooms.length}`);
  return NextResponse.json({ batches, liveRooms });
}