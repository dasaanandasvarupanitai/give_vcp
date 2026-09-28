import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { roomService, webhookReceiver } from "@/lib/livekit";

function roomServiceSafe() {
  return roomService();
}
import { TrackSource } from "livekit-server-sdk";
import { COL, type LiveSessionDoc } from "@/lib/types";

/**
 * POST /api/livekit-webhook
 * LiveKit -> Next.js -> Firebase. This is the ONLY writer of LiveSessions.
 * Events handled: participant_joined, participant_left, track_muted/unmuted
 * (camera), room_started/finished.
 */
export async function POST(req: Request) {
  const authHeader = req.headers.get("authorization") || "";
  const body = await req.text();

  let event;
  try {
    event = await webhookReceiver().receive(body, authHeader);
  } catch (err) {
    console.error("[webhook] signature validation failed", err);
    return NextResponse.json({ error: "invalid_signature" }, { status: 401 });
  }

  const db = adminDb();
  const room = event.room?.name || "";
  const identity = event.participant?.identity || "";
  const now = Date.now();

  // LiveKit redelivers webhooks (at-least-once) — a replayed participant_joined
  // would double-count rejoins and re-run writes. Dedupe on the event id;
  // idempotent events (room_started merge) pass through on repeat anyway.
  const eventId = (event as { id?: string }).id || "";
  if (eventId && identity) {
    try {
      const { roomRedis } = await import("@/lib/room-state");
      const fresh = await roomRedis().set(`wh:${eventId}`, "1", "EX", 3600, "NX");
      if (fresh !== "OK") {
        console.log(`[webhook] duplicate event ${event.event} ${eventId} — dropped`);
        return NextResponse.json({ ok: true, duplicate: true });
      }
    } catch {
      /* Redis down — process anyway (old behavior) */
    }
  }

  const sessionRef = room && identity ? db.collection(COL.liveSessions).doc(`${room}__${identity}`) : null;

  switch (event.event as string) {
    case "room_started": {
      await db.collection(COL.rooms).doc(room).set(
        { roomName: room, isLive: true, createdAt: now, pinned_speakers: [], subhosts: [] },
        { merge: true }
      );
      break;
    }

    case "participant_joined": {
      if (!sessionRef) break;
      // Backstop: an open camera-off readmission ticket means this identity
      // is NOT admitted — bounce them no matter what their client holds.
      try {
        const openTicket = await db
          .collection(COL.waitingRoom)
          .where("email", "==", identity)
          .where("room", "==", room)
          .where("reason", "in", ["camera_off", "host_removed"])
          .limit(5)
          .get();
        const blocked = openTicket.docs.some((d) => {
          const st = (d.data() as { status?: string }).status;
          return st === "waiting" || st === "denied";
        });
        if (blocked) {
          console.warn(`[webhook] ${identity} joined ${room} with an open readmission ticket — removing`);
          await roomServiceSafe().removeParticipant(room, identity).catch(() => {});
          break;
        }
      } catch {
        /* gate check is best-effort */
      }
      const name = event.participant?.name || identity;
      let role = "student";
      let batchId = "";
      try {
        const meta = JSON.parse(event.participant?.metadata || "{}");
        role = meta.role || "student";
        batchId = meta.batchId || "";
      } catch {
        /* metadata is optional */
      }
      const doc = await sessionRef.get();
      if (!doc.exists) {
        const data: LiveSessionDoc = {
          room,
          batchId,
          identity,
          name,
          role,
          first_join_time: now,
          join_time: now,
          leave_time: null,
          rejoin_count: 0,
          camera_on_ms: 0,
          camera_off_ms: 0,
          camera_off_start: null,
          active_session: true,
        };
        await sessionRef.set(data);
      } else {
        const prev = doc.data() as LiveSessionDoc;
        const updates: Partial<LiveSessionDoc> = {
          join_time: now,
          leave_time: null,
          active_session: true,
          name,
          role,
        };
        // Not currently marked active means this is a REJOIN.
        if (!prev.active_session) updates.rejoin_count = (prev.rejoin_count || 0) + 1;
        // A camera segment left open across a drop: close it against the old leave_time.
        if (prev.camera_off_start) {
          const end = prev.leave_time || now;
          updates.camera_off_ms = (prev.camera_off_ms || 0) + Math.max(0, end - prev.camera_off_start);
          updates.camera_off_start = null;
        }
        await sessionRef.update(updates);
      }
      break;
    }

    case "participant_left": {
      if (!sessionRef) break;
      const doc = await sessionRef.get();
      if (!doc.exists) break;
      const prev = doc.data() as LiveSessionDoc;
      const updates: Record<string, unknown> = {
        leave_time: now,
        active_session: false,
      };
      if (prev.camera_off_start) {
        updates.camera_off_ms = (prev.camera_off_ms || 0) + Math.max(0, now - prev.camera_off_start);
        updates.camera_off_start = null;
      }
      await sessionRef.update(updates);
      // Free the one-device slot immediately so the student can rejoin.
      await db.collection(COL.activeSessions).doc(identity).delete().catch(() => {});
      await db.collection(COL.hands).doc(`${room}__${identity}`).delete().catch(() => {});
      break;
    }

    case "track_muted": {
      if (!sessionRef) break;
      if (event.track?.source === TrackSource.CAMERA) {
        const doc = await sessionRef.get();
        if (doc.exists && (doc.data() as LiveSessionDoc).active_session) {
          await sessionRef.update({ camera_off_start: now });
        }
      }
      break;
    }

    case "track_unmuted": {
      if (!sessionRef) break;
      if (event.track?.source === TrackSource.CAMERA) {
        const doc = await sessionRef.get();
        if (!doc.exists) break;
        const prev = doc.data() as LiveSessionDoc;
        if (prev.camera_off_start) {
          await sessionRef.update({
            camera_off_ms: (prev.camera_off_ms || 0) + Math.max(0, now - prev.camera_off_start),
            camera_off_start: null,
          });
        }
      }
      break;
    }

    case "room_finished": {
      await db.collection(COL.rooms).doc(room).set({ isLive: false }, { merge: true });
      const open = await db
        .collection(COL.liveSessions)
        .where("room", "==", room)
        .where("active_session", "==", true)
        .get();
      const batch = db.batch();
      open.docs.forEach((d) => {
        const prev = d.data() as LiveSessionDoc;
        const updates: Record<string, unknown> = { active_session: false, leave_time: now };
        if (prev.camera_off_start) {
          updates.camera_off_ms = (prev.camera_off_ms || 0) + Math.max(0, now - prev.camera_off_start);
          updates.camera_off_start = null;
        }
        batch.update(d.ref, updates);
      });
      await batch.commit();
      break;
    }

    default:
      break;
  }

  return NextResponse.json({ ok: true });
}
