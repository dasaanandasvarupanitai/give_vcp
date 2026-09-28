import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { readCamStats, type CamStat } from "@/lib/cam-stats";
import { getRoster } from "@/lib/roster-cache";
import { COL, type RoomDoc } from "@/lib/types";

/**
 * GET /api/reports?batch=BatchA        → list of classes for the batch
 * GET /api/reports?room=<roomName>     → one class report (students only)
 *
 * Host-only. STUDENTS ONLY in every row: the batch roster is the row list —
 * host, co-hosts, guests and the recording bot are never reported. The
 * camera cron exempts exactly those people, so its accounting only ever
 * contains roster students anyway.
 *
 * Accuracy: camera numbers are sampled by the cron once a minute (±1 min).
 * Join/leave times are exact — they come from LiveKit participant webhooks.
 */

interface SessRow {
  identity: string;
  name: string;
  role: string;
  firstJoin: number;
  lastLeave: number;
  stillIn: boolean;
  rejoins: number;
  kicks: number;
}
interface ArchiveDoc {
  batchId?: string;
  startedAt?: number;
  endedAt?: number;
  camStats?: Record<string, CamStat>;
  sessions?: Record<string, SessRow>;
}

export async function GET(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await isHost(user.email, user.uid))) {
    return NextResponse.json({ error: "host_only" }, { status: 403 });
  }

  const url = new URL(req.url);
  const batchId = (url.searchParams.get("batch") || "").trim();
  const room = (url.searchParams.get("room") || "").trim();
  if (!batchId && !room) return NextResponse.json({ error: "batch_or_room_required" }, { status: 400 });
  const db = adminDb();

  /* ---------- mode 1: class list for a batch ---------- */
  if (batchId && !room) {
    const roster = await getRoster(batchId);
    const rosterSet = new Set(roster.map((s) => (s.email || "").toLowerCase()));

    const classes: Array<{
      room: string;
      startedAt: number;
      endedAt: number | null;
      lengthMs: number;
      present: number;
      rosterSize: number;
      live: boolean;
    }> = [];

    const archSnap = await db
      .collection("ClassArchive")
      .where("batchId", "==", batchId)
      .limit(50) // full docs carry whole chat transcripts — never unbounded
      .get()
      .catch(() => null);
    (archSnap?.docs || []).forEach((d) => {
      const a = d.data() as ArchiveDoc;
      const startedAt = a.startedAt || 0;
      const endedAt = a.endedAt || 0;
      const identities = new Set(
        [...Object.keys(a.camStats || {}), ...Object.keys(a.sessions || {})].map((i) => i.toLowerCase())
      );
      classes.push({
        room: d.id,
        startedAt,
        endedAt,
        // startedAt=0 (old/broken archive) would make length = the epoch — never show that
        lengthMs: startedAt && endedAt ? Math.max(0, endedAt - startedAt) : 0,
        present: [...identities].filter((i) => rosterSet.has(i)).length,
        rosterSize: roster.length,
        live: false,
      });
    });

    // Classes running right now (report of a live class = current numbers).
    const liveSnap = await db
      .collection(COL.rooms)
      .where("batchId", "==", batchId)
      .where("isLive", "==", true)
      .get()
      .catch(() => null);
    const archived = new Set(classes.map((c) => c.room));
    const now = Date.now();
    (liveSnap?.docs || []).forEach((d) => {
      if (archived.has(d.id)) return;
      const r = d.data() as RoomDoc;
      const startedAt = r.createdAt || 0;
      classes.push({
        room: d.id,
        startedAt,
        endedAt: null,
        lengthMs: Math.max(0, now - startedAt),
        present: -1, // counted on open — live numbers move every minute
        rosterSize: roster.length,
        live: true,
      });
    });

    classes.sort((a, b) => (b.endedAt || Date.now()) - (a.endedAt || Date.now()));
    console.log(`[reports] batch=${batchId} classes=${classes.length} roster=${roster.length}`);
    return NextResponse.json({ batchId, rosterSize: roster.length, classes });
  }

  /* ---------- mode 2: one class report ---------- */
  const roomDoc = await db.collection(COL.rooms).doc(room).get().catch(() => null);
  const roomData = roomDoc?.exists ? (roomDoc.data() as RoomDoc) : null;
  const archDoc = await db.collection("ClassArchive").doc(room).get().catch(() => null);
  const arch = archDoc?.exists ? (archDoc.data() as ArchiveDoc) : null;
  if (!roomData && !arch) return NextResponse.json({ error: "not_found" }, { status: 404 });

  const effBatch = arch?.batchId || roomData?.batchId || "";
  const now = Date.now();
  const startedAt = arch?.startedAt || roomData?.createdAt || 0;
  const endedAt = arch?.endedAt || roomData?.endedAt || null;
  const live = !endedAt && roomData?.isLive === true;

  let camStats: Record<string, CamStat> = arch?.camStats || {};
  let sessions: Record<string, SessRow> = arch?.sessions || {};
  if (!arch) {
    // Live (or never archived) class: current Redis accounting + webhook rows.
    camStats = await readCamStats(room);
    const sessSnap = await db
      .collection(COL.liveSessions)
      .where("room", "==", room)
      .get()
      .catch(() => null);
    (sessSnap?.docs || []).forEach((d) => {
      const s = d.data() as {
        identity?: string;
        name?: string;
        role?: string;
        first_join_time?: number;
        join_time?: number;
        leave_time?: number | null;
        active_session?: boolean;
        rejoin_count?: number;
        camera_violations?: number;
      };
      if (!s.identity) return;
      sessions[s.identity] = {
        identity: s.identity,
        name: s.name || s.identity,
        role: s.role || "",
        firstJoin: s.first_join_time || s.join_time || 0,
        lastLeave: s.leave_time || now,
        stillIn: s.active_session === true,
        rejoins: s.rejoin_count || 0,
        kicks: s.camera_violations || 0,
      };
    });
  }

  const lengthMs = startedAt ? Math.max(0, (endedAt || now) - startedAt) : 0;
  const roster = await getRoster(effBatch);

  const students = roster.map((s) => {
    const email = (s.email || "").toLowerCase();
    const cam = camStats[email];
    const sess = sessions[email];
    const present = !!(cam || sess);
    const onMs = Math.max(0, cam?.onMs || 0);
    const offMs = Math.max(0, cam?.offMs || 0);
    const observedMs = onMs + offMs; // minutes the cron actually saw them in class
    const onlineMs = observedMs || (sess ? Math.max(0, (sess.lastLeave || now) - (sess.firstJoin || startedAt)) : 0);
    return {
      email,
      name: s.name || sess?.name || email,
      present,
      firstJoin: sess?.firstJoin || cam?.firstSeen || 0,
      lastLeave: sess ? (sess.stillIn ? 0 : sess.lastLeave) : cam?.lastSeen || 0, // 0 = still inside
      rejoins: sess?.rejoins || 0,
      offs: cam?.offs || 0,
      onMs,
      offMs,
      onlineMs,
      kicks: Math.max(cam?.kicks || 0, sess?.kicks || 0),
      kickedMs: Math.max(0, cam?.kickedMs || 0),
      onPctOfClass: lengthMs ? Math.min(100, Math.round((onMs / lengthMs) * 100)) : 0,
      onPctOfOwn: onlineMs ? Math.min(100, Math.round((onMs / onlineMs) * 100)) : 0,
    };
  });

  students.sort((a, b) => {
    if (a.present !== b.present) return a.present ? -1 : 1; // absent last
    return (a.firstJoin || Infinity) - (b.firstJoin || Infinity);
  });

  console.log(
    `[reports] room=${room} students=${students.length} present=${students.filter((x) => x.present).length} live=${live}`
  );
  return NextResponse.json({
    room,
    batchId: effBatch,
    startedAt,
    endedAt,
    lengthMs,
    live,
    rosterSize: roster.length,
    students,
  });
}
