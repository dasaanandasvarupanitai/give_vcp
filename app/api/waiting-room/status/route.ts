import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { createToken } from "@/lib/livekit";
import { createSession, indexSession, SESSION_COOKIE } from "@/lib/room-sessions";
import { rateLimit } from "@/lib/rate-limit";
import { COL, type WaitingRoomDoc } from "@/lib/types";

/**
 * GET /api/waiting-room/status?reqId=...&guestId=...
 * Polled by the waiting screen. When the host admits, the backend has already
 * minted a token and stored it on the doc — handed back exactly once.
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const reqId = url.searchParams.get("reqId") || "";
  const guestId = url.searchParams.get("guestId") || "";
  if (!reqId) return NextResponse.json({ error: "reqId_required" }, { status: 400 });

  // Polls arrive every few seconds while waiting — cap abuse without
  // breaking the 3s poll (60/min is 3x the normal cadence). Fail-open.
  if (!(await rateLimit(`wrstatus:${reqId}`, 60, 60))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  const doc = await adminDb().collection(COL.waitingRoom).doc(reqId).get();
  if (!doc.exists) return NextResponse.json({ status: "not_found" }, { status: 404 });

  const data = doc.data() as WaitingRoomDoc;
  // Guests authenticate their poll with the guestId they were given.
  if (data.guestId && data.guestId !== guestId) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }
  // STUDENT tickets carry an email — only that Google account may poll it.
  // A reqId overheard or leaked must not mint someone else's class token.
  if (data.email) {
    const user = await requireUser(req);
    if (!user || user.email !== data.email) {
      return NextResponse.json({ error: "forbidden" }, { status: 403 });
    }
  }

  // Duplicate-ticket heal: the waiter polls THIS reqId, but the host may
  // have admitted a sibling ticket for the same person — adopt that decision.
  if (data.status === "waiting") {
    const identity = data.email || data.guestId || "";
    if (identity) {
      const sibs = await adminDb()
        .collection(COL.waitingRoom)
        .where("room", "==", data.room)
        .where("status", "==", "admitted")
        .limit(10)
        .get()
        .catch(() => null);
      const twin = sibs?.docs.find((d) => {
        if (!d.id) return false;
        const x = d.data() as WaitingRoomDoc;
        return (x.email || x.guestId || "") === identity && !!x.token;
      });
      if (twin) {
        const xd = twin.data() as WaitingRoomDoc;
        const token = xd.token || "";
        await twin.ref.update({ token: "" }).catch(() => {});
        return NextResponse.json({
          status: "admitted",
          room: data.room,
          role: xd.role || "listener",
          identity,
          name: xd.name,
          token,
          url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
        });
      }
    }
  }

  if (data.status === "admitted") {
    const role = data.role === "student" ? "student" : "guest";
    const identity = data.email || data.guestId || "";
    let token = data.token || "";
    if (!token) {
      // Token already consumed (page re-opened, later poll). The host HAS
      // approved this person for this room — re-mint so one Admit means entry
      // for the whole class. Never into a dead class, though.
      const rd = await adminDb()
        .collection(COL.rooms)
        .doc(data.room)
        .get()
        .catch(() => null);
      const live = rd?.exists ? (rd.data() as { isLive?: boolean }).isLive !== false : false;
      if (!live) {
        return NextResponse.json({
          status: "ended",
          batchId: data.batchId || "",
          type: data.type || "guest",
        });
      }
      // NEVER re-mint over an open camera-kick: if this person currently has
      // a waiting/denied camera_off ticket, the only way back in is turning
      // the camera on (auto-readmit) or a fresh host admit. A saved old
      // ticket id must not become a backdoor. Checked for guests by guestId
      // too — anonymous guests are kicked by their guest id, not an email.
      if (data.email || data.guestId) {
        const kickQuery = data.email
          ? adminDb()
              .collection(COL.waitingRoom)
              .where("email", "==", data.email)
              .where("room", "==", data.room)
              .where("reason", "in", ["camera_off", "host_removed"])
              .limit(10)
              .get()
          : adminDb()
              .collection(COL.waitingRoom)
              .where("guestId", "==", data.guestId)
              .where("room", "==", data.room)
              .where("reason", "in", ["camera_off", "host_removed"])
              .limit(10)
              .get();
        const openKick = await kickQuery.catch(() => null);
        const blocked = openKick?.docs.some(
          (d) =>
            d.id !== doc.id &&
            ["waiting", "denied"].includes((d.data() as WaitingRoomDoc).status || "")
        );
        if (blocked) {
          console.log(`[wr] re-mint refused, open kick: ${data.email || data.guestId}`);
          return NextResponse.json({
            status: "ended",
            batchId: data.batchId || "",
            type: data.type || "guest",
          });
        }
      }
      token = await createToken({
        identity: identity || `guest_${reqId}`,
        name: data.name || "",
        room: data.room,
        role,
        metadata: { batchId: data.batchId || "", role, email: data.email || "" },
      });
      console.log(`[wr] re-mint ${identity || reqId} role=${role} room=${data.room}`);
    }
    // Server-side handoff: token goes into a Redis session + HttpOnly
    // cookie — plus the legacy raw-token path that guest entry relies on.
    const sid = await createSession({
      identity: identity || `guest_${reqId}`,
      room: data.room,
      role,
      token,
      url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
      name: data.name || "",
    });
    await indexSession(data.room, identity || `guest_${reqId}`, sid).catch(() => {});
    await doc.ref.update({ token: "" }).catch(() => {});
    const out = NextResponse.json({
      status: "admitted",
      room: data.room,
      role,
      identity,
      name: data.name,
      token, // legacy handoff — guest fallback entry
      url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
    });
    out.cookies.set(SESSION_COOKIE, sid, {
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      ...(process.env.NEXT_PUBLIC_APP_URL?.startsWith("https") ? { secure: true } : {}),
      maxAge: 6 * 60 * 60,
    });
    return out;
  }

  return NextResponse.json({
    status: data.status,
    batchId: data.batchId || "",
    type: data.type || "guest",
    reason: data.reason || "",
  });
}
