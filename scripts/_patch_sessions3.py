import pathlib

def patch(path, old, new):
    p = pathlib.Path(path)
    s = p.read_text(encoding="utf-8")
    assert old in s, f"MISS {path}: {old[:80]!r}"
    p.write_text(s.replace(old, new, 1), encoding="utf-8")
    print(f"OK {path}")

# ===== proctor: kicking a student revokes their room session instantly =====
patch("lib/proctor.ts",
"""      await sendToRoom(room, { t: "camera_kick", reqId: ticket.id, room }, [identity]).catch(() => {});
      try {
        await roomService().removeParticipant(room, identity);
      } catch {
        // already gone — still record the violation
      }""",
"""      await sendToRoom(room, { t: "camera_kick", reqId: ticket.id, room }, [identity]).catch(() => {});
      // Revoke the server-side room session — a hard refresh cannot walk the
      // student back in with a stored pass.
      await revokeRoomSession(room, identity).catch(() => {});
      try {
        await roomService().removeParticipant(room, identity);
      } catch {
        // already gone — still record the violation
      }""")

patch("lib/proctor.ts",
"""import { TrackSource, type ParticipantInfo } from "livekit-server-sdk";""",
"""import { TrackSource, type ParticipantInfo } from "livekit-server-sdk";
import { revokeRoomSession } from "./room-sessions";""")

# ===== webhook backstop: anyone who joins while a readmission ticket is open
# gets removed server-side within ~1s, whatever their client thinks. =====
patch("app/api/livekit-webhook/route.ts",
"""    case "participant_joined": {
      if (!sessionRef) break;""",
"""    case "participant_joined": {
      if (!sessionRef) break;
      // Backstop: an open camera-off readmission ticket means this identity
      // is NOT admitted — bounce them no matter what their client holds.
      try {
        const openTicket = await db
          .collection(COL.waitingRoom)
          .where("email", "==", identity)
          .where("room", "==", room)
          .where("status", "==", "waiting")
          .where("reason", "==", "camera_off")
          .limit(1)
          .get();
        if (!openTicket.empty) {
          console.warn(`[webhook] ${identity} joined ${room} with an open readmission ticket — removing`);
          await roomServiceSafe().removeParticipant(room, identity).catch(() => {});
          break;
        }
      } catch {
        /* gate check is best-effort */
      }""")

patch("app/api/livekit-webhook/route.ts",
"""import { webhookReceiver } from "@/lib/livekit";""",
"""import { roomService, webhookReceiver } from "@/lib/livekit";""")

# add the tiny helper (avoid name clash with local svc usage)
patch("app/api/livekit-webhook/route.ts",
"""import { roomService, webhookReceiver } from "@/lib/livekit";""",
"""import { roomService, webhookReceiver } from "@/lib/livekit";

function roomServiceSafe() {
  return roomService();
}""")

# ===== join page: localStorage token storage is dead — the cookie IS the pass =====
patch("app/join/page.tsx",
"""      const res = await api("/api/token", { body: { room, batchId: batch } });
      if (res.ok) {
        storeToken(room, res.data);
        enterRoom(room, batch);
        return true;
      }""",
"""      const res = await api("/api/token", { body: { room, batchId: batch } });
      if (res.ok) {
        // The server set the HttpOnly session cookie — nothing stored client-side.
        enterRoom(room, batch);
        return true;
      }""")

print("ALL DONE")
