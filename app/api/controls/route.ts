import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { createToken, egressClient, roomService, sendToRoom } from "@/lib/livekit";
import { drainRoomState, setFlags as setFlagsRedis, setSpotlight } from "@/lib/room-state";
import { drainCamStats } from "@/lib/cam-stats";
import { dropRoster } from "@/lib/roster-cache";
import { setStaff } from "@/lib/room-state";
import { wrPublish } from "@/lib/realtime";
import { createSession, indexSession, revokeRoomSession } from "@/lib/room-sessions";
import { TrackType } from "livekit-server-sdk";
import { breakoutRoom, COL, type RoomDoc, type WaitingRoomDoc } from "@/lib/types";

/**
 * POST /api/controls { action, room, target?, payload? }  — STAFF ONLY.
 * All in-class realtime (chat, hands, prompts, spotlight) rides the LiveKit
 * data channel between clients; this API persists staff decisions and
 * broadcasts the resulting room state. Zero Firestore reads per student action.
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: { action?: string; room?: string; target?: string; payload?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const { action } = body;
  const room = (body.room || "").trim();
  const target = (body.target || "").trim();
  if (!action || !room) return NextResponse.json({ error: "bad_request" }, { status: 400 });

  const host = await isHost(user.email, user.uid);
  if (!host) return NextResponse.json({ error: "host_only" }, { status: 403 });

  const db = adminDb();
  const svc = roomService();
  const roomDoc = await db.collection(COL.rooms).doc(room).get();
  const roomData = roomDoc.exists ? (roomDoc.data() as RoomDoc) : null;

  const stateSnapshot = () => ({
    t: "state",
    hostEmail: roomData?.hostEmail || "",
    subhosts: roomData?.subhosts || [],
    guests: roomData?.guests || [],
    shareOk: roomData?.shareOk || [],
    spotlight: roomData?.pinned_speakers || [],
    recording: roomData?.recording?.active || false,
    flags: {
      autoMute: roomData?.autoMute === true,
      allowUnmute: roomData?.allowUnmute === true,
      allowShare: roomData?.allowShare === true,
    },
  });

  switch (action) {
    case "mute_all":
    case "mute_all_except": {
      const except = new Set<string>([
        user.email,
        ...((body.payload?.except as string[]) || []),
        ...(roomData?.subhosts || []),
        ...(roomData?.hostEmail ? [roomData.hostEmail] : []),
      ]);
      const participants = await svc.listParticipants(room);
      for (const p of participants) {
        if (except.has(p.identity)) continue;
        for (const track of p.tracks) {
          if (track.type === TrackType.AUDIO && !track.muted) {
            await svc.mutePublishedTrack(room, p.identity, track.sid, true).catch(() => {});
          }
        }
      }
      return NextResponse.json({ ok: true });
    }

    case "mute_one": {
      if (!target) return NextResponse.json({ error: "target_required" }, { status: 400 });
      const participants = await svc.listParticipants(room);
      const p = participants.find((x) => x.identity === target);
      if (!p) return NextResponse.json({ error: "not_in_room" }, { status: 404 });
      for (const track of p.tracks) {
        if (track.type === TrackType.AUDIO && !track.muted) {
          await svc.mutePublishedTrack(room, target, track.sid, true).catch(() => {});
        }
      }
      return NextResponse.json({ ok: true });
    }

    case "kick": {
      if (!target) return NextResponse.json({ error: "target_required" }, { status: 400 });
      // Removal has TEETH: re-entry = fresh knock + fresh host admit.
      // 1) every open ticket for this person in this room becomes
      //    denied/host_removed (kills the admitted-resume + re-mint path),
      // 2) their server session is revoked (refresh cannot walk back in),
      // 3) removed from the media room; the webhook bounces held-JWT rejoins.
      const open = await db
        .collection(COL.waitingRoom)
        .where("email", "==", target)
        .where("room", "==", room)
        .get()
        .catch(() => null);
      const live = open?.docs.filter((d) => {
        const st = (d.data() as WaitingRoomDoc).status;
        return st === "admitted" || st === "waiting";
      }) || [];
      if (live.length) {
        const b = db.batch();
        live.forEach((d) => b.update(d.ref, { status: "denied", reason: "host_removed" }));
        await b.commit().catch(() => {});
      } else {
        // No ticket existed (enrolled student) — create the block fresh.
        await db.collection(COL.waitingRoom).add({
          type: "guest",
          email: target,
          name: target,
          batchId: roomData?.batchId || "",
          room,
          reason: "host_removed",
          status: "denied",
          requestedAt: Date.now(),
        });
      }
      console.log(`[kick] ${target} removed from ${room} by ${user.email} — re-entry requires fresh admit`);
      await revokeRoomSession(room, target).catch(() => {});
      await svc.removeParticipant(room, target);
      return NextResponse.json({ ok: true });
    }

    case "spotlight": {
      const targets = ((body.payload?.targets as string[]) || []).slice(0, 2);
      await roomDoc.ref.set({ pinned_speakers: targets }, { merge: true });
      await setSpotlight(room, targets); // mirror to Redis for late joiners
      await sendToRoom(room, { t: "spotlight", targets });
      return NextResponse.json({ ok: true });
    }

    case "promote_subhost": {
      if (!target) return NextResponse.json({ error: "target_required" }, { status: 400 });
      await roomDoc.ref.set({ subhosts: [...(roomData?.subhosts || []), target] }, { merge: true });
      const staffSet = new Set<string>([roomData?.hostEmail || "", ...(roomData?.subhosts || []), target].filter(Boolean) as string[]);
      await setStaff(room, [...staffSet]).catch(() => {});
      // Release their one-device slot so they can reconnect with the new role.
      await db.collection(COL.activeSessions).doc(target).delete().catch(() => {});
      const fresh = await roomDoc.ref.get();
      const fd = fresh.data() as RoomDoc;
      await sendToRoom(room, stateSnapshotWith(fd));
      await sendToRoom(room, { t: "refresh" }, [target]);
      return NextResponse.json({ ok: true });
    }

    case "move_breakout": {
      const targets = (body.payload?.targets as string[]) || (target ? [target] : []);
      const n = Number(body.payload?.n || 1);
      const breakout = breakoutRoom(room, n);
      for (const t of targets) {
        const token = await createToken({
          identity: t,
          name: t,
          room: breakout,
          role: "student",
          metadata: { batchId: roomData?.batchId || "", role: "student", breakoutOf: room },
        });
        // Session for the breakout room so the client's /room fetch passes
        // the gate — the token itself never travels through the browser.
        const sid = await createSession({
          identity: t,
          room: breakout,
          role: "student",
          token,
          url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
          name: t,
        });
        await indexSession(breakout, t, sid).catch(() => {});
        await sendToRoom(room, { t: "breakout", room: breakout, batchId: roomData?.batchId || "" }, [t]);
      }
      return NextResponse.json({ ok: true, breakout });
    }

    case "set_flags": {
      const flags: Record<string, unknown> = {};
      if (typeof body.payload?.autoMute === "boolean") flags.autoMute = body.payload.autoMute;
      if (typeof body.payload?.allowUnmute === "boolean") flags.allowUnmute = body.payload.allowUnmute;
      if (typeof body.payload?.allowShare === "boolean") flags.allowShare = body.payload.allowShare;
      await roomDoc.ref.set(flags, { merge: true });
      // Mic/screen publish permissions live in tokens → non-staff reissue once.
      const fresh = await roomDoc.ref.get();
      const fd = fresh.data() as RoomDoc;
      await setFlagsRedis(room, {
        autoMute: fd.autoMute === true,
        allowUnmute: fd.allowUnmute === true,
        allowShare: fd.allowShare === true,
      }); // mirror to Redis for late joiners
      await sendToRoom(room, stateSnapshotWith(fd));
      if ("allowUnmute" in flags || "allowShare" in flags) {
        await sendToRoom(room, { t: "refresh", skipStaff: true });
      }
      return NextResponse.json({ ok: true });
    }

    case "allow_share": {
      if (!target) return NextResponse.json({ error: "target_required" }, { status: 400 });
      const allowed = body.payload?.allowed !== false;
      const cur = new Set(roomData?.shareOk || []);
      if (allowed) cur.add(target);
      else cur.delete(target);
      await roomDoc.ref.set({ shareOk: [...cur] }, { merge: true });
      const fresh = await roomDoc.ref.get();
      const fd = fresh.data() as RoomDoc;
      await sendToRoom(room, stateSnapshotWith(fd));
      await sendToRoom(room, { t: "refresh" }, [target]);
      return NextResponse.json({ ok: true });
    }

    case "set_guest": {
      if (!target) return NextResponse.json({ error: "target_required" }, { status: 400 });
      const guests = new Set(roomData?.guests || []);
      if (body.payload?.guest === false) guests.delete(target);
      else guests.add(target);
      await roomDoc.ref.set({ guests: [...guests] }, { merge: true });
      const fresh = await roomDoc.ref.get();
      const fd = fresh.data() as RoomDoc;
      await sendToRoom(room, stateSnapshotWith(fd));
      await sendToRoom(room, { t: "refresh" }, [target]);
      return NextResponse.json({ ok: true });
    }

    case "end_class": {
      // Stop an active recording FIRST so the MP3 finalizes before the room dies.
      const rec = roomData?.recording;
      if (rec?.active && rec.egressId) {
        await egressClient().stopEgress(rec.egressId).catch(() => {});
        await roomDoc.ref.set({ recording: { active: false } }, { merge: true });
        await sendToRoom(room, { t: "recording", active: false, detail: "Recording saved — class ended" });
      }
      // Archive the room's ephemeral state into ONE Firestore doc: chat
      // transcript (Redis), camera accounting (Redis, cron-sampled), and the
      // exact webhook join/leave rows (LiveSessions). Always written — a
      // chat-less class still needs its attendance report.
      const chatLog = await drainRoomState(room).catch(() => [] as unknown[]);
      const camStats = await drainCamStats(room).catch(() => ({}) as Record<string, unknown>);
      const sessSnap = await db
        .collection(COL.liveSessions)
        .where("room", "==", room)
        .get()
        .catch(() => null);
      const sessions: Record<string, unknown> = {};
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
          lastLeave: s.leave_time || Date.now(),
          stillIn: s.active_session === true,
          rejoins: s.rejoin_count || 0,
          kicks: s.camera_violations || 0,
        };
      });
      void dropRoster(roomData?.batchId || "");
      await db
        .collection("ClassArchive")
        .doc(room)
        .set(
          {
            room,
            batchId: roomData?.batchId || "",
            archivedBy: user.email,
            startedAt: roomData?.createdAt || 0,
            endedAt: Date.now(),
            messageCount: chatLog.length,
            chat: chatLog,
            camStats,
            sessions,
          },
          { merge: true }
        )
        .catch(() => {});
      console.log(
        `[end_class] archived ${room}: ${chatLog.length} chat, ${Object.keys(camStats).length} camera rows, ${Object.keys(sessions).length} sessions`
      );
      await roomDoc.ref.set({ isLive: false, endedAt: Date.now() }, { merge: true });
      // Release every waiting ticket (guests + camera-kicked students) —
      // nobody stays stranded on a waiting screen after the class ends.
      const openTickets = await db
        .collection(COL.waitingRoom)
        .where("room", "==", room)
        .where("status", "==", "waiting")
        .get()
        .catch(() => null);
      if (openTickets && !openTickets.empty) {
        const tk = db.batch();
        openTickets.docs.forEach((d) => {
          tk.update(d.ref, { status: "ended" });
          wrPublish(`wr:${d.id}`, "changed");
        });
        await tk.commit().catch(() => {});
        console.log(`[end_class] released ${openTickets.size} waiting ticket(s) for ${room}`);
      }
      await sendToRoom(room, { t: "end" });
      // Let the end broadcast flush before the room dies — otherwise clients
      // get a raw disconnect instead of their farewell screen.
      await new Promise((r) => setTimeout(r, 800));
      await svc.deleteRoom(room).catch(() => {});
      return NextResponse.json({ ok: true });
    }

    default:
      return NextResponse.json({ error: "unknown_action" }, { status: 400 });
  }
}

/** Fresh state snapshot after a write (the pre-read roomData is stale). */
function stateSnapshotWith(fd: RoomDoc) {
  return {
    t: "state",
    hostEmail: fd.hostEmail || "",
    subhosts: fd.subhosts || [],
    guests: fd.guests || [],
    shareOk: fd.shareOk || [],
    spotlight: fd.pinned_speakers || [],
    recording: fd.recording?.active || false,
    flags: {
      autoMute: fd.autoMute === true,
      allowUnmute: fd.allowUnmute === true,
      allowShare: fd.allowShare === true,
    },
  };
}
