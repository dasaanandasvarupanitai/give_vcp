import { NextResponse } from "next/server";
import { requireUser } from "@/lib/api-auth";
import { getSession } from "@/lib/room-sessions";
import { roomService, sendToRoom } from "@/lib/livekit";
import { adminDb } from "@/lib/firebase-admin";
import { appendChat, getStaff, setHand, setStaff } from "@/lib/room-state";
import { rateLimit } from "@/lib/rate-limit";
import { COL, type ChatMsg, type RoomDoc } from "@/lib/types";

/**
 * POST /api/room/say { room, type: "chat" | "hand", ... }
 * Server-authoritative ingest for student-initiated room events. The server —
 * not any browser — validates membership and permissions, persists state to
 * Redis, and broadcasts to the room via the LiveKit Server API. Every action
 * is logged server-side; a tampered client can no longer spoof chat/hands.
 */
export async function POST(req: Request) {
  const user = await requireUser(req); // guests have no Google session — session cookie below
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  let body: { room?: string; type?: string; text?: string; to?: string; raised?: boolean; id?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }
  const room = (body.room || "").trim();
  const type = body.type || "";
  if (!room || !["chat", "hand"].includes(type)) {
    return NextResponse.json({ error: "bad_request" }, { status: 400 });
  }

  // Identity: Google account email, or — for admitted guests — their server
  // room session (rsid HttpOnly cookie carries the guest_ id).
  let identity = user?.email || "";
  let displayName = user?.name || "";
  if (!identity) {
    const cookieHeader = req.headers.get("cookie") || "";
    const sid = cookieHeader
      .split(";")
      .map((c) => c.trim())
      .find((c) => c.startsWith("rsid="))
      ?.slice(5);
    const session = await getSession(sid);
    if (!session || !session.identity.startsWith("guest_")) {
      return NextResponse.json({ error: "unauthorized" }, { status: 401 });
    }
    identity = session.identity;
    displayName = session.name || session.identity;
  }

  // Flood guard: 30 events / 10s per person per room. Fail-open by design.
  if (!(await rateLimit(`say:${room}:${identity}`, 30, 10))) {
    return NextResponse.json({ error: "rate_limited" }, { status: 429 });
  }

  // You must actually BE in the room to speak into it (server-side check
  // against the LiveKit participant list — no browser trust).
  let inRoom = false;
  try {
    const participants = await roomService().listParticipants(room);
    inRoom = participants.some((p) => p.identity === identity);
  } catch {
    return NextResponse.json({ error: "room_not_found" }, { status: 404 });
  }
  if (!inRoom) return NextResponse.json({ error: "not_in_room" }, { status: 403 });

  // Staff set from the Redis mirror (zero Firestore reads per message).
  // On a cold miss, fall back to the Rooms doc once and re-mirror.
  let staffArr = await getStaff(room);
  if (!staffArr.length) {
    const rd = await adminDb().collection(COL.rooms).doc(room).get().catch(() => null);
    const roomData = rd && rd.exists ? (rd.data() as RoomDoc) : null;
    staffArr = [roomData?.hostEmail || "", ...(roomData?.subhosts || [])].filter(Boolean) as string[];
    if (staffArr.length) await setStaff(room, staffArr).catch(() => {});
  }
  const staff = new Set<string>(staffArr);
  const isStaff = staff.has(identity);

  if (type === "hand") {
    const raised = body.raised === true;
    await setHand(room, identity, raised);
    console.log(`[say] hand ${raised ? "raised" : "lowered"} by ${identity} in ${room}`);
    await sendToRoom(room, { t: "hand", identity, raised });
    return NextResponse.json({ ok: true });
  }

  // type === "chat"
  const text = (body.text || "").toString().slice(0, 2000).trim();
  if (!text) return NextResponse.json({ error: "empty" }, { status: 400 });
  const to = (body.to || "*").toString();

  // Private-chat rules (server-enforced): staff may PM anyone; students may
  // PM staff only (the target must be staff); Everyone is always allowed.
  if (to !== "*" && to !== identity) {
    if (!isStaff && !staff.has(to)) {
      return NextResponse.json({ error: "private_chat_forbidden" }, { status: 403 });
    }
  }

  const msg: ChatMsg = {
    // Client-supplied ids only accepted if well-formed — a crafted id must not
    // inject junk into the dedupe keyspace. Otherwise the server mints one.
    id:
      typeof body.id === "string" && /^[a-zA-Z0-9_-]{6,40}$/.test(body.id)
        ? body.id
        : `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    from: identity,
    name: displayName || identity,
    text,
    to,
    at: Date.now(),
  };
  await appendChat(room, msg);
  console.log(`[say] chat ${identity} -> ${to === "*" ? "everyone" : to} in ${room} (${text.length} chars)`);
  // Private messages ride the wire ONLY to the two parties — broadcasting a
  // PM to the room and relying on clients to filter hands it to every browser.
  await sendToRoom(room, { t: "chat", ...msg }, to === "*" ? undefined : [to, identity]);
  return NextResponse.json({ ok: true, id: msg.id });
}
