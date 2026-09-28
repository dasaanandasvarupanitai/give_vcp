import { adminDb } from "./firebase-admin";
import { roomService, sendToRoom } from "./livekit";
import { TrackSource, type ParticipantInfo } from "livekit-server-sdk";
import { revokeRoomSession } from "./room-sessions";
import { camKick, camTick, getCamStat, settleKick } from "./cam-stats";
import { addKickBlock, isKickBlocked } from "./kick-block";
import { notifyWaitingRoomChange } from "./waiting-room-events";
import { COL, FIVE_MIN_MS, type RoomDoc } from "./types";

/**
 * The 5-minute camera rule — runs every minute. Reads camera state DIRECTLY
 * from the LiveKit server (listParticipants), NOT from webhooks: LiveKit
 * 1.13.7 never delivers track_muted/track_unmuted webhook events (verified
 * from logs), so a webhook-driven camera_off_start could never be set.
 *
 * Camera-off = no camera track at all, or the camera track muted. State
 * (how long the camera has been off) lives in-process — single-app-container
 * deployment. On kick the violation is written to LiveSessions (server-
 * authoritative) and the student is parked in the WaitingRoom "student" list.
 *
 * Exempt: hosts, co-hosts, and guests (per Rooms doc AND token metadata).
 */
type CamState = { since: number };
const camState: Map<string, CamState> =
  ((globalThis as { __camState?: Map<string, CamState> }).__camState ??=
    new Map());

export async function enforceCameraRule(): Promise<{
  watched: number;
  offNow: string[];
  kicked: string[];
}> {
  const now = Date.now();
  const live = await adminDb().collection(COL.rooms).where("isLive", "==", true).get();

  const offNow: string[] = [];
  const kicked: string[] = [];
  let watched = 0;

  for (const rd of live.docs) {
    const room = rd.id;
    const r = rd.data() as RoomDoc;
    const exempt = new Set<string>();
    [r.hostEmail, ...(r.subhosts || []), ...(r.guests || [])].forEach((id) => {
      if (id) exempt.add(id);
    });

    let participants: ParticipantInfo[] = [];
    try {
      participants = await roomService().listParticipants(room);
    } catch {
      continue; // room vanished between query and now
    }

    for (const p of participants) {
      const identity = p.identity || "";
      if (!identity || exempt.has(identity)) continue;
      // The recording bot has no camera — without this the camera rule
      // kicked EGRESS mid-class (killing the recording) and wrote fake
      // "EG_..." waiting tickets.
      const kind = String((p as { kind?: unknown }).kind ?? "");
      if (kind === "EGRESS" || kind === "1" || identity.startsWith("EG_")) continue;

      // Belt and braces: token metadata role also exempts staff/guests.
      let role = "";
      try {
        role = (JSON.parse(p.metadata || "{}").role as string) || "";
      } catch {
        /* metadata optional */
      }
      if (role === "host" || role === "subhost" || role === "guest" || role === "listener") continue;

      watched++;
      const cam = (p.tracks || []).find((t) => t.source === TrackSource.CAMERA);
      const cameraOff = !cam || cam.muted === true;
      const key = `${room}__${identity}`;

      // Denylist enforcement: this person was kicked from THIS class and has
      // now reappeared — a held JWT slipped past the webhook (missed event).
      // Eject silently; their entry gates still show the correct screens.
      if (await isKickBlocked(room, identity)) {
        console.log(`[cron] denylist eject ${identity} from ${room} (held-JWT rejoin)`);
        await revokeRoomSession(room, identity).catch(() => {});
        try {
          await roomService().removeParticipant(room, identity);
        } catch {
          /* already gone */
        }
        kicked.push(identity);
        continue;
      }

      // Reports accounting: one sample per student per minute into Redis
      // (survives app restarts — unlike the in-process kick timer below).
      await camTick(room, identity, !cameraOff, now);

      if (!cameraOff) {
        camState.delete(key);
        // Back in class with the camera on — close the kicked-out clock.
        await settleKick(room, identity, now);
        continue;
      }
      offNow.push(identity);

      const st = camState.get(key);
      const since = st?.since ?? now;
      if (!st) camState.set(key, { since });
      // Rule (a): after the FIRST camera kick there is no grace period — the
      // next camera-off is an instant kick. First offense still gets 5 minutes.
      let priorKicks = 0;
      try {
        priorKicks = (await getCamStat(room, identity))?.kicks || 0;
      } catch {
        /* Redis down — fall back to the 5-minute grace */
      }
      const due = priorKicks >= 1 || now - since >= FIVE_MIN_MS;
      if (!due) continue;

      // Camera rule violated — park in the Students waiting room and kick.
      // Ticket FIRST, then tell the student's own client (so it can show the
      // waiting screen instead of dumping them home), then remove them.
      const ticket = await adminDb().collection(COL.waitingRoom).add({
        type: "student",
        email: identity,
        name: identity,
        batchId: r.batchId || "",
        room,
        reason: "camera_off",
        status: "waiting",
        requestedAt: now,
      });
      // End older ADMITTED readmission tickets for this person — a saved
      // ticket id must never work as a re-entry pass after a fresh kick.
      // (Entry after a kick = camera-on auto-readmit or a NEW host admit.)
      const oldAdm = await adminDb()
        .collection(COL.waitingRoom)
        .where("email", "==", identity)
        .where("room", "==", room)
        .where("reason", "==", "camera_off")
        .where("status", "==", "admitted")
        .get()
        .catch(() => null);
      if (oldAdm && !oldAdm.empty) {
        const b = adminDb().batch();
        oldAdm.docs.forEach((d) => b.update(d.ref, { status: "ended" }));
        await b.commit().catch(() => {});
        console.log(`[cron] ended ${oldAdm.size} stale admitted ticket(s) for ${identity}`);
      }
      await sendToRoom(room, { t: "camera_kick", reqId: ticket.id, room }, [identity]).catch(() => {});
      // Revoke the server-side room session — a hard refresh cannot walk the
      // student back in with a stored pass.
      await revokeRoomSession(room, identity).catch(() => {});
      try {
        await roomService().removeParticipant(room, identity);
      } catch {
        // already gone — still record the violation
      }
      camState.delete(key);
      await camKick(room, identity);
      // Denylist: if they sneak back in with the JWT the webhook never
      // bounced, the next cron pass ejects them (see top of loop).
      await addKickBlock(room, identity);
      const ref = adminDb().collection(COL.liveSessions).doc(`${room}__${identity}`);
      const snap = await ref.get().catch(() => null);
      if (snap && snap.exists) {
        await ref
          .update({
            camera_off_ms: ((snap.data() as { camera_off_ms?: number }).camera_off_ms || 0) + (now - since),
            kicked_for_camera: true,
            camera_violations: ((snap.data() as { camera_violations?: number }).camera_violations || 0) + 1,
          })
          .catch(() => {});
      }
      notifyWaitingRoomChange(room);
      kicked.push(identity);
    }
  }

  return { watched, offNow, kicked };
}
