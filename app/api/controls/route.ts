import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { createToken, egressClient, roomService, sendToRoom } from "@/lib/livekit";
import { readCamStats, settleKick, wipeCamStats } from "@/lib/cam-stats";
import { readChatLog, wipeRoomState, setFlags as setFlagsRedis, setSpotlight } from "@/lib/room-state";
import { addKickBlock } from "@/lib/kick-block";
import { dropRoster } from "@/lib/roster-cache";
import { setStaff } from "@/lib/room-state";
import { wrPublish } from "@/lib/realtime";
import { createSession, indexSession, revokeAllRoomSessions, revokeRoomSession } from "@/lib/room-sessions";
import { refreshAdminSnapshot } from "@/lib/portal";
import { StreamOutput, StreamProtocol, TrackSource, TrackType } from "livekit-server-sdk";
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
  // Never mutate a room that doesn't exist — a typo'd room name would
  // otherwise create junk docs (set/merge happily creates).
  if (!roomDoc.exists) return NextResponse.json({ error: "room_not_found" }, { status: 404 });
  const roomData = roomDoc.data() as RoomDoc;

  // Room-scoped staff gate: any portal teacher/admin (host) OR a promoted co-host.
  // Multiple teachers can manage or end the meeting even if the original creator goes offline.
  const isPortalTeacher = host;
  const isCoHost = (roomData.subhosts || []).includes(user.email);
  const isRoomHost = roomData.hostEmail === user.email || isPortalTeacher;
  if (!isRoomHost && !isCoHost) {
    return NextResponse.json({ error: "not_room_staff" }, { status: 403 });
  }

  const stateSnapshot = () => ({
    t: "state",
    hostEmail: roomData?.hostEmail || "",
    subhosts: roomData?.subhosts || [],
    guests: roomData?.guests || [],
    shareOk: roomData?.shareOk || [],
    spotlight: roomData?.pinned_speakers || [],
    recording: roomData?.recording?.active || false,
    streaming: roomData?.liveStream?.active === true,
    flags: {
      autoMute: roomData?.autoMute === true,
      allowUnmute: roomData?.allowUnmute === true,
      allowShare: roomData?.allowShare === true,
    },
  });

  /** Only an authorized host (room creator or portal teacher) may start/stop a public stream or promote co-hosts. */
  const requireRoomOwner = () => {
    if (!isRoomHost) {
      return NextResponse.json({ error: "host_only" }, { status: 403 });
    }
    return null;
  };

  /**
   * Co-hosts cannot kick/mute/spotlight/move the primary host.
   */
  const protectHost = (targets: string[]) => {
    if (roomData?.hostEmail && targets.includes(roomData.hostEmail) && !isRoomHost) {
      return NextResponse.json({ error: "host_protected" }, { status: 403 });
    }
    return null;
  };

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
      const hostErr = protectHost([target]);
      if (hostErr) return hostErr;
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
      const hostErr = protectHost([target]);
      if (hostErr) return hostErr;
      // Removal has TEETH: re-entry = fresh knock + fresh host admit.
      // 1) every open ticket for this person in this room becomes
      //    denied/host_removed (kills the admitted-resume + re-mint path),
      // 2) their server session is revoked (refresh cannot walk back in),
      // 3) removed from the media room; the webhook bounces held-JWT rejoins
      //    and the cron denylist is the second net if that event is lost.
      // Tickets are matched by EMAIL or GUEST ID — anonymous guests have no
      // email, and their admitted ticket MUST die with the kick too.
      const byEmail = await db
        .collection(COL.waitingRoom)
        .where("email", "==", target)
        .where("room", "==", room)
        .get()
        .catch(() => null);
      const byGuest = target.startsWith("guest_")
        ? await db
            .collection(COL.waitingRoom)
            .where("guestId", "==", target)
            .where("room", "==", room)
            .get()
            .catch(() => null)
        : null;
      const live =
        [...(byEmail?.docs || []), ...(byGuest?.docs || [])].filter((d) => {
          const st = (d.data() as WaitingRoomDoc).status;
          return st === "admitted" || st === "waiting";
        }) || [];
      if (live.length) {
        const b = db.batch();
        live.forEach((d) => b.update(d.ref, { status: "denied", reason: "host_removed" }));
        await b.commit().catch(() => {});
      } else {
        // No ticket existed (enrolled student) — create the block fresh,
        // keyed correctly: guests by guestId, never a fake email.
        await db.collection(COL.waitingRoom).add({
          type: "guest",
          ...(target.startsWith("guest_") ? { guestId: target } : { email: target }),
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
      await addKickBlock(room, target);
      await svc.removeParticipant(room, target).catch((e: unknown) => {
        console.warn(`[kick] removeParticipant ${target} already gone:`, e);
      });
      return NextResponse.json({ ok: true });
    }

    case "request_unmute": {
      if (!target) return NextResponse.json({ error: "target_required" }, { status: 400 });
      const targetIsStaff =
        target === roomData.hostEmail || (roomData.subhosts || []).includes(target);
      const unmuteOk = [...new Set([...(roomData.unmuteOk || []), target])];
      await roomDoc.ref.set({ unmuteOk }, { merge: true });
      const canTargetShare =
        targetIsStaff ||
        roomData.allowShare === true ||
        (roomData.shareOk || []).includes(target);
      const sources: TrackSource[] = [
        TrackSource.CAMERA,
        TrackSource.MICROPHONE,
        ...(canTargetShare ? [TrackSource.SCREEN_SHARE] : []),
      ];
      // Grant MICROPHONE live on the media server so accepting the prompt unmutes immediately.
      await svc
        .updateParticipant(room, target, {
          permission: {
            canPublish: true,
            canPublishData: true,
            canSubscribe: true,
            canPublishSources: sources,
          },
        })
        .catch((e: unknown) => {
          console.warn(`[controls] updateParticipant request_unmute ${target}:`, e);
        });
      await sendToRoom(
        room,
        {
          t: "prompt",
          promptId: `${Date.now()}-u`,
          type: "request_unmute",
          from: user.email,
          name: user.name,
          target,
        },
        [target]
      );
      return NextResponse.json({ ok: true });
    }

    case "spotlight": {
      const targets = ((body.payload?.targets as string[]) || []).slice(0, 2);
      const hostErr = protectHost(targets);
      if (hostErr) return hostErr;
      await roomDoc.ref.set({ pinned_speakers: targets }, { merge: true });
      await setSpotlight(room, targets); // mirror to Redis for late joiners
      await sendToRoom(room, { t: "spotlight", targets });
      return NextResponse.json({ ok: true });
    }

    case "promote_subhost": {
      // Only the host mint co-hosts — a co-host must never grow the staff.
      const ownerErr2 = requireRoomOwner();
      if (ownerErr2) return ownerErr2;
      if (!target) return NextResponse.json({ error: "target_required" }, { status: 400 });
      // Dedupe — promoting twice must not grow the array.
      const subhosts = [...new Set([...(roomData.subhosts || []), target])];
      await roomDoc.ref.set({ subhosts }, { merge: true });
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
      const hostErr = protectHost(targets);
      if (hostErr) return hostErr;
      const rawN = Number(body.payload?.n);
      const n = Number.isInteger(rawN) && rawN >= 1 && rawN <= 99 ? rawN : 1;
      const breakout = breakoutRoom(room, n);
      await svc.createRoom({ name: breakout, emptyTimeout: 1800, departureTimeout: 1800 }).catch(() => {});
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

    case "go_live": {
      const ownerErr = requireRoomOwner();
      if (ownerErr) return ownerErr;
      if (roomData?.liveStream?.active && roomData.liveStream.egressId) {
        return NextResponse.json({ error: "already_streaming" }, { status: 409 });
      }
      // Platform one-click: the ingest URL (incl. stream key) lives in the
      // server's .env — the host never pastes or sees it. "custom" keeps the
      // paste-your-own-RTMP escape hatch.
      const platform = String(body.payload?.platform || "").trim();
      let url = "";
      if (platform === "youtube") url = (process.env.YOUTUBE_RTMP_URL || "").trim();
      else if (platform === "facebook") url = (process.env.FACEBOOK_RTMP_URL || "").trim();
      else if (platform === "custom") url = String(body.payload?.url || "").trim();
      if (!/^rtmps?:\/\//i.test(url) || url.length > 600) {
        return NextResponse.json(
          {
            error: platform === "custom" ? "bad_stream_url" : "not_configured",
            detail:
              platform === "custom"
                ? "Enter a valid rtmp:// ingest URL."
                : `Server admin must set ${platform === "youtube" ? "YOUTUBE_RTMP_URL" : "FACEBOOK_RTMP_URL"} in .env`,
          },
          { status: platform === "custom" ? 400 : 503 }
        );
      }
      // Speaker layout, audio + video, pushed straight to the platform's
      // RTMP ingest. The key stays inside egress — never persisted.
      const info = await egressClient().startRoomCompositeEgress(
        room,
        new StreamOutput({ protocol: StreamProtocol.RTMP, urls: [url] }),
        { layout: "speaker" }
      );
      await roomDoc.ref.set(
        { liveStream: { active: true, egressId: info.egressId, platform, startedAt: Date.now() } },
        { merge: true }
      );
      console.log(`[go_live] ${room} → ${platform} by ${user.email} (egress ${info.egressId})`);
      await sendToRoom(room, { t: "streaming", active: true, platform });
      return NextResponse.json({ ok: true, platform });
    }

    case "stop_live": {
      const ownerErr = requireRoomOwner();
      if (ownerErr) return ownerErr;
      const egressId = roomData?.liveStream?.egressId;
      if (roomData?.liveStream?.active && egressId) {
        await egressClient().stopEgress(egressId).catch((e: unknown) => {
          console.error(`[stop_live] stopEgress failed for ${room}:`, e);
        });
      }
      await roomDoc.ref.set({ liveStream: { active: false } }, { merge: true });
      console.log(`[stop_live] ${room} by ${user.email}`);
      await sendToRoom(room, { t: "streaming", active: false });
      return NextResponse.json({ ok: true });
    }

    case "set_flags": {
      const flags: Record<string, unknown> = {};
      if (typeof body.payload?.autoMute === "boolean") flags.autoMute = body.payload.autoMute;
      if (typeof body.payload?.allowUnmute === "boolean") {
        flags.allowUnmute = body.payload.allowUnmute;
        if (body.payload.allowUnmute === false) flags.unmuteOk = [];
      }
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
      const hostErr = protectHost([target]);
      if (hostErr) return hostErr;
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
      const hostErr = protectHost([target]);
      if (hostErr) return hostErr;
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
      // Mark the room dead FIRST so no new join/enter/admit can slip in during teardown.
      await roomDoc.ref.set({ isLive: false, endedAt: Date.now() }, { merge: true });
      await revokeAllRoomSessions(room).catch(() => {});
      // Stop an active public stream FIRST — the platform must see a clean
      // RTMP end, not a dead connection.
      if (roomData?.liveStream?.active && roomData.liveStream.egressId) {
        await egressClient().stopEgress(roomData.liveStream.egressId).catch(() => {});
        await roomDoc.ref.set({ liveStream: { active: false } }, { merge: true });
      }
      // Stop an active recording FIRST so the MP3 finalizes before the room dies.
      const rec = roomData?.recording;
      if (rec?.active && rec.egressId) {
        await egressClient().stopEgress(rec.egressId).catch(() => {});
        await roomDoc.ref.set({ recording: { active: false } }, { merge: true });
        await sendToRoom(room, { t: "recording", active: false, detail: "Recording saved — class ended" });
      }
      // READ the ephemeral state first, write the archive, and only wipe
      // Redis once the write succeeded — a transient Firestore error must
      // never permanently destroy the transcript or camera accounting.
      const [chatLog, camStats, sessSnap] = await Promise.all([
        readChatLog(room),
        readCamStats(room),
        db.collection(COL.liveSessions).where("room", "==", room).get().catch(() => null),
      ]);
      // Anyone still kicked out when the class ends — close their kicked-time
      // clock now, or the report under-counts their time out.
      const endNow = Date.now();
      Object.values(camStats).forEach((s) => {
        if (s.kickedAt) {
          s.kickedMs = (s.kickedMs || 0) + Math.max(0, endNow - s.kickedAt);
          s.kickedAt = 0;
        }
      });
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
      // JSON round-trip strips any undefined the drains may have let through —
      // Firestore rejects the WHOLE write on a single undefined field.
      const archive = JSON.parse(
        JSON.stringify({
          room,
          batchId: roomData?.batchId || "",
          archivedBy: user.email,
          startedAt: roomData?.createdAt || 0,
          endedAt: Date.now(),
          messageCount: chatLog.length,
          chat: chatLog,
          camStats,
          sessions,
        })
      );
      await db
        .collection("ClassArchive")
        .doc(room)
        .set(archive, { merge: true })
        .then(() => {
          // Archive landed — now safe to drain Redis.
          return Promise.all([wipeRoomState(room), wipeCamStats(room)]);
        })
        .catch((e: unknown) => {
          // NEVER silent — a failed archive is a lost attendance report.
          // Redis state is left intact for a manual end_class retry.
          console.error(`[end_class] ARCHIVE WRITE FAILED for ${room}:`, e);
        });
      console.log(
        `[end_class] archived ${room}: ${chatLog.length} chat, ${Object.keys(camStats).length} camera rows, ${Object.keys(sessions).length} sessions`
      );
      // Admin snapshot must flip back to "Start class" immediately.
      await refreshAdminSnapshot().catch((e) => console.error("[end_class] snapshot refresh failed:", e));
      // Clear active_sessions held for this room.
      const activeSnap = await db
        .collection(COL.activeSessions)
        .where("room", "==", room)
        .get()
        .catch(() => null);
      if (activeSnap && !activeSnap.empty) {
        for (let i = 0; i < activeSnap.docs.length; i += 400) {
          const b = db.batch();
          activeSnap.docs.slice(i, i + 400).forEach((d) => b.delete(d.ref));
          await b.commit().catch(() => {});
        }
      }
      // End EVERY waiting/admitted/denied ticket for this room — zero guest
      // approvals or waiting tickets ever survive class end.
      const openTickets = await db
        .collection(COL.waitingRoom)
        .where("room", "==", room)
        .where("status", "in", ["waiting", "admitted", "denied"])
        .get()
        .catch(() => null);
      if (openTickets && !openTickets.empty) {
        for (let i = 0; i < openTickets.docs.length; i += 400) {
          const tk = db.batch();
          openTickets.docs.slice(i, i + 400).forEach((d) => {
            tk.update(d.ref, { status: "ended", token: "" });
            wrPublish(`wr:${d.id}`, "changed");
          });
          await tk.commit().catch(() => {});
        }
        console.log(`[end_class] closed ${openTickets.size} waiting/admitted ticket(s) for ${room}`);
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
    streaming: fd.liveStream?.active === true,
    flags: {
      autoMute: fd.autoMute === true,
      allowUnmute: fd.allowUnmute === true,
      allowShare: fd.allowShare === true,
    },
  };
}
