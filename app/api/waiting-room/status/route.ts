import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { createSession, indexSession, SESSION_COOKIE } from "@/lib/room-sessions";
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

  const doc = await adminDb().collection(COL.waitingRoom).doc(reqId).get();
  if (!doc.exists) return NextResponse.json({ status: "not_found" }, { status: 404 });

  const data = doc.data() as WaitingRoomDoc;
  // Guests authenticate their poll with the guestId they were given.
  if (data.guestId && data.guestId !== guestId) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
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
    const res: Record<string, unknown> = {
      status: "admitted",
      room: data.room,
      role: data.role || "listener",
      identity: data.email || data.guestId || "",
      name: data.name,
    };
    if (data.token) {
      // Server-side handoff: token goes into a Redis session + HttpOnly
      // cookie — it is never exposed to page JavaScript.
      const sid = await createSession({
        identity: data.email || data.guestId || "",
        room: data.room,
        role: (res.role as string) || "listener",
        token: data.token,
        url: process.env.NEXT_PUBLIC_LIVEKIT_URL,
        name: data.name || "",
      });
      await indexSession(data.room, data.email || data.guestId || "", sid).catch(() => {});
      res.token = data.token; // legacy handoff — guest fallback entry
      await doc.ref.update({ token: "" });
      const out = NextResponse.json(res);
      out.cookies.set(SESSION_COOKIE, sid, {
        httpOnly: true,
        sameSite: "lax",
        path: "/",
        ...(process.env.NEXT_PUBLIC_APP_URL?.startsWith("https") ? { secure: true } : {}),
        maxAge: 6 * 60 * 60,
      });
      return out;
    }
    return NextResponse.json(res);
  }

  return NextResponse.json({
    status: data.status,
    batchId: data.batchId || "",
    type: data.type || "guest",
    reason: data.reason || "",
  });
}
