import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { COL, type LiveSessionDoc } from "@/lib/types";

/**
 * GET /api/reports?batch=BatchA[&room=...]
 * Host only. Server-side aggregation over LiveSessions — students never
 * query proctoring data themselves.
 */
export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await isHost(user.email, user.uid))) {
    return NextResponse.json({ error: "host_only" }, { status: 403 });
  }

  const url = new URL(req.url);
  const batchId = (url.searchParams.get("batch") || "").trim();
  const room = (url.searchParams.get("room") || "").trim();

  let query = adminDb().collection(COL.liveSessions) as FirebaseFirestore.Query;
  if (room) query = query.where("room", "==", room);
  else if (batchId) query = query.where("batchId", "==", batchId);
  else return NextResponse.json({ error: "batch_or_room_required" }, { status: 400 });

  const snap = await query.get();

  interface Aggregate {
    identity: string;
    name: string;
    sessions: number;
    total_online_ms: number;
    camera_on_ms: number;
    camera_off_ms: number;
    rejoin_count: number;
    camera_violations: number;
    entries: Array<{
      room: string;
      join_time: number | null;
      leave_time: number | null;
      active_session: boolean;
      first_join_time: number | null;
    }>;
  }
  const byIdentity = new Map<string, Aggregate>();

  for (const doc of snap.docs) {
    const s = doc.data() as LiveSessionDoc;
    let agg = byIdentity.get(s.identity);
    if (!agg) {
      agg = {
        identity: s.identity,
        name: s.name || s.identity,
        sessions: 0,
        total_online_ms: 0,
        camera_on_ms: 0,
        camera_off_ms: 0,
        rejoin_count: 0,
        camera_violations: 0,
        entries: [],
      };
      byIdentity.set(s.identity, agg);
    }
    const end = s.leave_time || (s.active_session ? Date.now() : s.join_time || 0);
    const online = Math.max(0, end - (s.join_time || s.first_join_time || end));
    agg.sessions += 1;
    agg.total_online_ms += online;
    // camera_on_ms: remainder of online time minus tracked off durations
    const offOpen = s.camera_off_start ? Math.max(0, Date.now() - s.camera_off_start) : 0;
    agg.camera_off_ms += (s.camera_off_ms || 0) + offOpen;
    agg.camera_on_ms += Math.max(0, online - ((s.camera_off_ms || 0) + offOpen));
    agg.rejoin_count += s.rejoin_count || 0;
    agg.camera_violations += s.camera_violations || 0;
    agg.entries.push({
      room: s.room,
      join_time: s.first_join_time || s.join_time || null,
      leave_time: s.leave_time || null,
      active_session: !!s.active_session,
      first_join_time: s.first_join_time || null,
    });
  }

  return NextResponse.json({
    batchId,
    room,
    generatedAt: Date.now(),
    students: [...byIdentity.values()].sort((a, b) => b.total_online_ms - a.total_online_ms),
  });
}
