/**
 * SSE stream: pushes the waiting-room list to the host instantly when someone
 * requests admission — replaces 4-second polling (zero Firestore reads while
 * nothing changes). One list read per connection + one per actual change.
 */
import { NextResponse } from "next/server";
import { adminDb, isHost } from "@/lib/firebase-admin";
import { verifyIdToken } from "@/lib/api-auth";
import { COL, type WaitingRoomDoc } from "@/lib/types";

export const dynamic = "force-dynamic";

import { onWaitingRoomChange } from "@/lib/waiting-room-events";
import { dedupeNewestPerIdentity } from "@/lib/waiting-list";

async function listFor(room: string) {
  const snap = await adminDb()
    .collection(COL.waitingRoom)
    .where("room", "==", room)
    .where("status", "==", "waiting")
    .get();
  // ONE card per person — identical to the manage:list action, so the SSE
  // push can never resurrect a duplicate the REST poll removed.
  return dedupeNewestPerIdentity(
    snap.docs.map((d) => ({ id: d.id, ...(d.data() as WaitingRoomDoc) }))
  ).reverse(); // oldest first — fair queue order
}

export async function GET(req: Request) {
  // EventSource cannot send an Authorization header — accept the token in the
  // query string (or the classic header for programmatic clients).
  const header = req.headers.get("authorization") || "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7) : null;
  const token = new URL(req.url).searchParams.get("token") || bearer || "";
  const user = token ? await verifyIdToken(token) : null;
  if (!user) return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (!(await isHost(user.email, user.uid))) {
    return NextResponse.json({ error: "host_only" }, { status: 403 });
  }
  const room = new URL(req.url).searchParams.get("room") || "";
  if (!room) return NextResponse.json({ error: "room_required" }, { status: 400 });

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let closed = false;
      const push = async () => {
        if (closed) return;
        try {
          const items = await listFor(room);
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ items })}\n\n`));
        } catch {
          /* transient read failure — next event re-pushes */
        }
      };
      const listener = (payload: string) => {
        try {
          const p = JSON.parse(payload);
          if (p.room === room) push();
        } catch {}
      };
      const off = onWaitingRoomChange(listener);
      const ping = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`: ping\n\n`));
        } catch {
          closed = true;
          clearInterval(ping);
        }
      }, 25_000);
      await push(); // initial list
      req.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(ping);
        off();
        try {
          controller.close();
        } catch {}
      });
    },
  });

  return new NextResponse(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
