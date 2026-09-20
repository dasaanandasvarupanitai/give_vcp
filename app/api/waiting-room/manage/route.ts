import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { createToken } from "@/lib/livekit";
import { wrPublish } from "@/lib/realtime";
import { COL, type WaitingRoomDoc } from "@/lib/types";

/**
 * POST /api/waiting-room/manage { action: list|admit|deny, room, reqId? }
 * Host/sub-host only. Admit mints and stores the entry token on the doc so
 * the waiter's next status poll receives it.
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await isHost(user.email, user.uid))) {
    return NextResponse.json({ error: "host_only" }, { status: 403 });
  }

  let body: { action?: string; room?: string; reqId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const db = adminDb();

  if (body.action === "list") {
    const room = (body.room || "").trim();
    if (!room) return NextResponse.json({ error: "room_required" }, { status: 400 });
    const snap = await db
      .collection(COL.waitingRoom)
      .where("room", "==", room)
      .where("status", "==", "waiting")
      .get();
    const items = snap.docs
      .map((d) => ({ id: d.id, ...(d.data() as WaitingRoomDoc) }))
      .sort((a, b) => a.requestedAt - b.requestedAt);
    // Purge bot tickets (old egress-kick garbage).
    const strays = items.filter((i) => (i.email || i.name || "").startsWith("EG_"));
    if (strays.length) {
      const b = db.batch();
      strays.forEach((i) => b.delete(db.collection(COL.waitingRoom).doc(i.id)));
      await b.commit().catch(() => {});
    }
    const clean = strays.length ? items.filter((i) => !strays.includes(i)) : items;
    return NextResponse.json({ items: clean });
  }

  if (body.action === "admit" || body.action === "deny") {
    if (!body.reqId) return NextResponse.json({ error: "reqId_required" }, { status: 400 });
    const ref = db.collection(COL.waitingRoom).doc(body.reqId);
    const doc = await ref.get();
    if (!doc.exists) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const data = doc.data() as WaitingRoomDoc;

    if (body.action === "deny") {
      await ref.update({ status: "denied" });
      wrPublish(`wr:${body.reqId}`, "changed");
      return NextResponse.json({ ok: true, status: "denied" });
    }

    // admit
    const identity = data.email || data.guestId || `guest_${body.reqId}`;
    // Guests are real participants now: same mic/camera/chat abilities as
    // students, but exempt from the camera rule (role "guest").
    const role: "student" | "guest" = data.reason === "camera_off" ? "student" : "guest";
    const token = await createToken({
      identity,
      name: data.name || identity,
      room: data.room,
      role,
      metadata: { batchId: data.batchId || "", role, email: data.email || "" },
    });
    await ref.update({ status: "admitted", token, role });
    wrPublish(`wr:${body.reqId}`, "changed");
    // End sibling duplicate tickets for the same person + room (double knocks).
    const sibs = await db
      .collection(COL.waitingRoom)
      .where("room", "==", data.room)
      .where("status", "==", "waiting")
      .get()
      .catch(() => null);
    if (sibs) {
      const twins = sibs.docs.filter((d) => {
        if (d.id === body.reqId) return false;
        const x = d.data() as WaitingRoomDoc;
        return (x.email || x.guestId || "") === identity;
      });
      if (twins.length) {
        const b = db.batch();
        twins.forEach((d) => {
          b.update(d.ref, { status: "ended" });
          wrPublish(`wr:${d.id}`, "changed");
        });
        await b.commit().catch(() => {});
      }
    }
    return NextResponse.json({ ok: true, status: "admitted" });
  }

  return NextResponse.json({ error: "unknown_action" }, { status: 400 });
}
