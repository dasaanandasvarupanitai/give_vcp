import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { requireUser } from "@/lib/api-auth";
import { createToken } from "@/lib/livekit";
import { wrPublish } from "@/lib/realtime";
import { clearKickBlock } from "@/lib/kick-block";
import { COL, type RoomDoc, type WaitingRoomDoc } from "@/lib/types";
import { dedupeNewestPerIdentity } from "@/lib/waiting-list";

/**
 * POST /api/waiting-room/manage { action: list|admit|deny, room, reqId? }
 * Host AND co-hosts of the room (user flow: "admin/host/co-host admit them").
 * Admit mints and stores the entry token on the doc so the waiter's next
 * status poll receives it.
 */
export async function POST(req: Request) {
  const user = await requireUser(req);
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: { action?: string; room?: string; reqId?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const db = adminDb();
  const portalHost = await isHost(user.email, user.uid);

  // Staff for THIS room = portal teacher (host/admin) OR a promoted co-host.
  const roomStaff = async (room: string): Promise<boolean> => {
    if (portalHost) return true;
    if (!room) return false;
    const rd = await db.collection(COL.rooms).doc(room).get().catch(() => null);
    const subs = rd?.exists ? (rd.data() as RoomDoc).subhosts || [] : [];
    return subs.includes(user.email);
  };

  if (body.action === "list") {
    const room = (body.room || "").trim();
    if (!room) return NextResponse.json({ error: "room_required" }, { status: 400 });
    if (!(await roomStaff(room))) {
      return NextResponse.json({ error: "host_only" }, { status: 403 });
    }
    const snap = await db
      .collection(COL.waitingRoom)
      .where("room", "==", room)
      .where("status", "==", "waiting")
      .get();
    // ONE card per person (shared helper — the SSE feed uses the same rule).
    const deduped = dedupeNewestPerIdentity(
      snap.docs.map((d) => ({ id: d.id, ...(d.data() as WaitingRoomDoc) }))
    );
    // Purge bot tickets (old egress-kick garbage).
    const strays = deduped.filter((i) => (i.email || i.name || "").startsWith("EG_"));
    if (strays.length) {
      const b = db.batch();
      strays.forEach((i) => b.delete(db.collection(COL.waitingRoom).doc(i.id)));
      await b.commit().catch(() => {});
    }
    const clean = strays.length ? deduped.filter((i) => !strays.includes(i)) : deduped;
    clean.reverse(); // oldest request first — fair queue order
    return NextResponse.json({ items: clean });
  }

  if (body.action === "admit" || body.action === "deny") {
    if (!body.reqId) return NextResponse.json({ error: "reqId_required" }, { status: 400 });
    const ref = db.collection(COL.waitingRoom).doc(body.reqId);
    const doc = await ref.get();
    if (!doc.exists) return NextResponse.json({ error: "not_found" }, { status: 404 });
    const data = doc.data() as WaitingRoomDoc;
    if (!(await roomStaff(data.room))) {
      return NextResponse.json({ error: "host_only" }, { status: 403 });
    }

    if (body.action === "deny") {
      console.log(`[wr] DENY reqId=${body.reqId} identity=${data.email || data.guestId} room=${data.room} by=${user.email}`);
      await ref.update({ status: "denied" });
      wrPublish(`wr:${body.reqId}`, "changed");
      return NextResponse.json({ ok: true, status: "denied" });
    }

    // admit
    const identity = data.email || data.guestId || `guest_${body.reqId}`;
    const rd = await db.collection(COL.rooms).doc(data.room).get().catch(() => null);
    const roomData = rd?.exists ? (rd.data() as RoomDoc) : null;
    if (!roomData || roomData.isLive !== true) {
      return NextResponse.json(
        { error: "class_ended", detail: "Cannot admit into an ended class." },
        { status: 403 }
      );
    }
    // The host's admit lifts the cron denylist — otherwise the next cron pass
    // would eject the freshly-admitted person (held-JWT protection).
    await clearKickBlock(data.room, identity);
    // Guests are real participants now: same mic/camera/chat abilities as
    // students, but exempt from the camera rule (role "guest"). A re-knocked
    // STUDENT (type "student") re-enters as a student — camera rule included.
    const role: "student" | "guest" =
      data.type === "student" || data.reason === "camera_off" ? "student" : "guest";
    const canShare =
      roomData.allowShare === true || (roomData.shareOk?.includes(identity) ?? false);
    const canUnmute =
      roomData.allowUnmute === true || (roomData.unmuteOk?.includes(identity) ?? false);
    const token = await createToken({
      identity,
      name: data.name || identity,
      room: data.room,
      role,
      canShare,
      canUnmute,
      metadata: { batchId: data.batchId || "", role, email: data.email || "" },
    });
    await ref.update({ status: "admitted", token, role });
    wrPublish(`wr:${body.reqId}`, "changed");
    console.log(`[wr] ADMIT reqId=${body.reqId} identity=${identity} room=${data.room} role=${role} by=${user.email}`);
    // Host admission overrides any camera-kick/removal block for this person in
    // this class only (never across meetings).
    const kickField = data.email ? "email" : "guestId";
    const kicks = await db
      .collection(COL.waitingRoom)
      .where(kickField, "==", identity)
      .where("room", "==", data.room)
      .where("reason", "in", ["camera_off", "host_removed"])
      .get()
      .catch(() => null);
    if (kicks) {
      const stale = kicks.docs.filter((d) => {
        if (d.id === body.reqId) return false;
        const st = (d.data() as WaitingRoomDoc).status;
        return st === "waiting" || st === "denied";
      });
      if (stale.length) {
        const b = db.batch();
        stale.forEach((d) => {
          b.update(d.ref, { status: "ended" });
          wrPublish(`wr:${d.id}`, "changed");
        });
        await b.commit().catch(() => {});
      }
    }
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
