import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { roomService, webhookReceiver } from "@/lib/livekit";
import { revokeAllRoomSessions } from "@/lib/room-sessions";
import { TrackSource } from "livekit-server-sdk";
import { COL, type LiveSessionDoc, type RoomDoc, type WaitingRoomDoc } from "@/lib/types";

function roomServiceSafe() {
  return roomService();
}

/** Resolve the parent Rooms doc name (breakout rooms inherit parent liveness). */
function parentRoomName(room: string): string {
  const idx = room.indexOf("__breakout_");
  return idx >= 0 ? room.slice(0, idx) : room;
}

/**
 * POST /api/livekit-webhook
 * LiveKit -> Next.js -> Firebase. This is the ONLY writer of LiveSessions.
 * Strict security invariant: webhooks NEVER create Rooms docs and NEVER
 * flip an ended/missing room back to isLive: true.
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

  // LiveKit redelivers webhooks (at-least-once) — dedupe on event id.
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
      /* Redis down — process anyway */
    }
  }

  const sessionRef = room && identity ? db.collection(COL.liveSessions).doc(`${room}__${identity}`) : null;

  switch (event.event as string) {
    case "room_started": {
      // NEVER create a Rooms doc or set isLive: true here. If someone somehow
      // triggered a LiveKit room that is not live in Firestore, delete it immediately.
      const base = parentRoomName(room);
      const rd = await db.collection(COL.rooms).doc(base).get().catch(() => null);
      const isLive = !!(rd?.exists && (rd.data() as RoomDoc).isLive === true);
      if (!isLive) {
        console.warn(`[webhook] room_started for non-live/missing room ${room} — deleting`);
        await roomServiceSafe().deleteRoom(room).catch(() => {});
      }
      break;
    }

    case "participant_joined": {
      if (!sessionRef) break;
      // Ignore EGRESS bot for gate checks.
      const kind = String((event.participant as { kind?: unknown })?.kind ?? "");
      const isEgress = kind === "EGRESS" || kind === "1" || identity.startsWith("EG_");
      if (isEgress) break;

      // 1. Class-liveness gate: no one may stay in an ended or missing room.
      const base = parentRoomName(room);
      const rd = await db.collection(COL.rooms).doc(base).get().catch(() => null);
      const roomData = rd?.exists ? (rd.data() as RoomDoc) : null;
      if (!roomData || roomData.isLive !== true) {
        console.warn(`[webhook] ${identity} joined ended/missing room ${room} — ejecting`);
        await roomServiceSafe().removeParticipant(room, identity).catch(() => {});
        await roomServiceSafe().deleteRoom(room).catch(() => {});
        break;
      }

      const name = event.participant?.name || identity;
      let role = "student";
      let batchId = "";
      try {
        const meta = JSON.parse(event.participant?.metadata || "{}");
        role = meta.role || "student";
        batchId = meta.batchId || "";
      } catch {
        /* metadata optional */
      }

      // 2. Readmission gate (email or guestId): open kick/removal blocks entry.
      try {
        const kickField = identity.startsWith("guest_") ? "guestId" : "email";
        const openTicket = await db
          .collection(COL.waitingRoom)
          .where(kickField, "==", identity)
          .where("room", "==", base)
          .where("reason", "in", ["camera_off", "host_removed"])
          .limit(5)
          .get();
        const blocked = openTicket.docs.some((d) => {
          const st = (d.data() as { status?: string }).status;
          return st === "waiting" || st === "denied";
        });
        if (blocked) {
          console.warn(`[webhook] ${identity} joined ${room} with an open kick ticket — removing`);
          await roomServiceSafe().removeParticipant(room, identity).catch(() => {});
          break;
        }
      } catch {
        /* best-effort */
      }

      // 3. Guest admission gate: guests must hold an active ADMITTED ticket in THIS room.
      if (role === "guest" || role === "listener") {
        const markedGuest = (roomData.guests || []).includes(identity);
        if (!markedGuest) {
          const gField = identity.startsWith("guest_") ? "guestId" : "email";
          const adm = await db
            .collection(COL.waitingRoom)
            .where(gField, "==", identity)
            .where("room", "==", base)
            .where("status", "==", "admitted")
            .limit(1)
            .get()
            .catch(() => null);
          if (!adm || adm.empty) {
            console.warn(`[webhook] unapproved guest ${identity} joined ${room} — removing`);
            await roomServiceSafe().removeParticipant(room, identity).catch(() => {});
            break;
          }
        }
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
        if (!prev.active_session) updates.rejoin_count = (prev.rejoin_count || 0) + 1;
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
      if (doc.exists) {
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
      }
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
      // Only mark the parent room dead if this is NOT a breakout room.
      if (!room.includes("__breakout_")) {
        await db.collection(COL.rooms).doc(room).set({ isLive: false }, { merge: true });
        await revokeAllRoomSessions(room).catch(() => {});
        const open = await db
          .collection(COL.waitingRoom)
          .where("room", "==", room)
          .where("status", "in", ["waiting", "admitted", "denied"])
          .get()
          .catch(() => null);
        if (open && !open.empty) {
          const b = db.batch();
          open.docs.forEach((d) => b.update(d.ref, { status: "ended", token: "" }));
          await b.commit().catch(() => {});
        }
      }
      const openSess = await db
        .collection(COL.liveSessions)
        .where("room", "==", room)
        .where("active_session", "==", true)
        .get();
      if (!openSess.empty) {
        const batch = db.batch();
        openSess.docs.forEach((d) => {
          const prev = d.data() as LiveSessionDoc;
          const updates: Record<string, unknown> = { active_session: false, leave_time: now };
          if (prev.camera_off_start) {
            updates.camera_off_ms = (prev.camera_off_ms || 0) + Math.max(0, now - prev.camera_off_start);
            updates.camera_off_start = null;
          }
          batch.update(d.ref, updates);
        });
        await batch.commit();
      }
      break;
    }

    default:
      break;
  }

  return NextResponse.json({ ok: true });
}
