import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { getSession, revokeRoomSession } from "@/lib/room-sessions";
import { COL, type RoomDoc, type WaitingRoomDoc } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * GET /api/room-session?room=...
 * The room page asks the SERVER whether the holder of the rsid cookie may
 * enter this room right now. The LiveKit token is handed over only when:
 *  - a session exists for this exact room, AND
 *  - the caller's identity matches the session (signed-in users), AND
 *  - no open camera-off readmission ticket exists (kicked = blocked here).
 * Otherwise: 403 — the client falls back to the join flow.
 */
export async function GET(req: Request) {
  const user = await requireUser(req); // guests have their own gate below
  const room = new URL(req.url).searchParams.get("room") || "";
  if (!room) return NextResponse.json({ error: "room_required" }, { status: 400 });

  const cookieHeader = req.headers.get("cookie") || "";
  const sid = cookieHeader
    .split(";")
    .map((c) => c.trim())
    .find((c) => c.startsWith("rsid="))
    ?.slice(5);
  const session = await getSession(sid);
  console.log(`[room-session] cookie=${sid ? sid.slice(0, 8) : "NONE"} room=${room} hasSession=${!!session} match=${!!session && session.room === room} user=${user?.email || "anon"}`);
  if (!session || session.room !== room) {
    return NextResponse.json({ error: "no_session" }, { status: 403 });
  }
  // Guests (no Google session) may use their session; everyone else must match.
  if (user && session.identity !== user.email) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  // Class-liveness gate: when the host ends the class, the link dies for
  // EVERYONE until a new class starts — sessions included.
  {
    const rd = await adminDb().collection(COL.rooms).doc(room).get().catch(() => null);
    const isLive = !!(rd && rd.exists && (rd.data() as RoomDoc).isLive === true);
    if (!isLive) {
      await revokeRoomSession(room, session.identity).catch(() => {});
      return NextResponse.json({ status: "class_ended" }, { status: 403 });
    }
  }

  // Readmission gate: a kicked student cannot re-enter until admitted.
  if (user) {
    const pending = await adminDb()
      .collection(COL.waitingRoom)
      .where("email", "==", user.email)
      .where("room", "==", room)
      .where("reason", "in", ["camera_off", "host_removed"])
      .limit(5)
      .get()
      .catch(() => null);
    const blocked = pending && pending.docs.some((d) => {
      const st = (d.data() as WaitingRoomDoc).status;
      return st === "waiting" || st === "denied";
    });
    if (blocked) {
      return NextResponse.json({ status: "awaiting_readmission" }, { status: 403 });
    }
  }

  return NextResponse.json({
    ok: true,
    token: session.token,
    url: session.url,
    role: session.role,
    identity: session.identity,
    name: session.name || "",
    ...(session.snapshot || {}),
  });
}
