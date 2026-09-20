import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { egressClient, sendToRoom } from "@/lib/livekit";
import { COL, type RoomDoc } from "@/lib/types";
import { EncodedFileOutput, EncodedFileType } from "livekit-server-sdk";

/**
 * POST /api/egress { action: start|stop, room }  (host only)
 * Hidden audio-only recording via LiveKit Egress (room composite, no video),
 * written to local disk (RECORDINGS_DIR, mounted volume). MP3.
 *
 * Non-blocking start: booting the recording Chrome takes 3-5s, so the route
 * answers immediately ("starting"), the background job stores the egressId
 * when ready, and every state change is broadcast to the room over the data
 * channel. A failed start flips the state back and broadcasts the error.
 */
export const dynamic = "force-dynamic";

const g = globalThis as unknown as { __egressJobs?: Map<string, Promise<unknown>> };
if (!g.__egressJobs) g.__egressJobs = new Map();
const pendingJobs = g.__egressJobs;

async function broadcastRecording(room: string, active: boolean, detail?: string) {
  await adminDb().collection(COL.rooms).doc(room).set(
    { recording: { active, ...(detail ? { lastError: detail } : {}) } },
    { merge: true }
  );
  await sendToRoom(room, { t: "recording", active, detail });
}

export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await isHost(user.email, user.uid))) {
    return NextResponse.json({ error: "host_only" }, { status: 403 });
  }

  let body: { action?: string; room?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const room = (body.room || "").trim();
  if (!room) return NextResponse.json({ error: "room_required" }, { status: 400 });

  const db = adminDb();
  const roomRef = db.collection(COL.rooms).doc(room);
  const roomDoc = await roomRef.get();
  const roomData = roomDoc.exists ? (roomDoc.data() as RoomDoc) : null;

  if (body.action === "start") {
    if (roomData?.recording?.active) {
      return NextResponse.json({ ok: true, already: true, egressId: roomData.recording.egressId });
    }
    const dir = process.env.RECORDINGS_DIR || "/app/recordings";
    const filepath = `${dir}/${room.replace(/[^a-zA-Z0-9_-]/g, "_")}-${Date.now()}.mp3`;
    const fileOutput = new EncodedFileOutput({
      filepath,
      fileType: EncodedFileType.MP3,
    });

    // Mark as recording immediately; the background job confirms or reverts.
    await roomRef.set(
      { recording: { active: true, startedAt: Date.now(), file: filepath } },
      { merge: true }
    );
    await sendToRoom(room, { t: "recording", active: true });

    const job = (async () => {
      try {
        const info = await egressClient().startRoomCompositeEgress(
          room,
          fileOutput,
          "speaker",
          undefined,
          true
        );
        await roomRef.set(
          { recording: { active: true, egressId: info.egressId, startedAt: Date.now(), file: filepath } },
          { merge: true }
        );
        await sendToRoom(room, { t: "recording", active: true });
        console.log(`[egress] started room=${room} egressId=${info.egressId}`);
      } catch (err: any) {
        console.error(`[egress] start FAILED room=${room}:`, err?.message || err);
        await roomRef.set(
          { recording: { active: false, lastError: String(err?.message || err).slice(0, 300) } },
          { merge: true }
        );
        await sendToRoom(room, {
          t: "recording",
          active: false,
          detail: "Recording could not start: " + String(err?.message || err).slice(0, 120),
        });
      } finally {
        pendingJobs.delete(room);
      }
    })();
    pendingJobs.set(room, job);

    return NextResponse.json({ ok: true, starting: true });
  }

  if (body.action === "stop") {
    // If a start is still booting, wait for it so we can stop the real egress.
    const job = pendingJobs.get(room);
    if (job) await job.catch(() => {});
    const egressId = (await roomRef.get()).data() as RoomDoc | undefined;
    const id = (egressId as RoomDoc | null)?.recording?.egressId;
    if (!id) {
      // Never actually started — just flip the state back.
      await roomRef.set({ recording: { active: false } }, { merge: true });
      await sendToRoom(room, { t: "recording", active: false });
      return NextResponse.json({ ok: true, note: "not_started" });
    }
    try {
      await egressClient().stopEgress(id);
      await roomRef.set({ recording: { active: false } }, { merge: true });
      await sendToRoom(room, { t: "recording", active: false });
      console.log(`[egress] stopped room=${room} egressId=${id}`);
      return NextResponse.json({ ok: true });
    } catch (err: any) {
      const msg = String(err?.message || err);
      // Already finished/aborted on its own — treat as stopped.
      await roomRef.set({ recording: { active: false } }, { merge: true });
      await sendToRoom(room, { t: "recording", active: false });
      console.log(`[egress] stop note room=${room}: ${msg.slice(0, 120)}`);
      return NextResponse.json({ ok: true, note: msg.slice(0, 120) });
    }
  }

  return NextResponse.json({ error: "unknown_action" }, { status: 400 });
}
