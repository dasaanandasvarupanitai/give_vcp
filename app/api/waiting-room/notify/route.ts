import { NextResponse } from "next/server";
import { adminDb } from "@/lib/firebase-admin";
import { wrSubscribe } from "@/lib/realtime";
import { COL, type WaitingRoomDoc } from "@/lib/types";

export const dynamic = "force-dynamic";

/**
 * GET /api/waiting-room/notify?reqId=...&guestId=...
 * SSE for the WAITER (guest or readmission student). The moment the host
 * admits/denies, Redis pub/sub wakes this stream and the client refetches
 * its status instantly — no more 1.5s polling delay.
 *
 * Auth: same capability model as the status poll — knowing reqId+guestId IS
 * the credential (verified against the ticket before subscribing).
 */
export async function GET(req: Request) {
  const url = new URL(req.url);
  const reqId = url.searchParams.get("reqId") || "";
  const guestId = url.searchParams.get("guestId") || "";
  if (!reqId) return NextResponse.json({ error: "reqId_required" }, { status: 400 });

  const doc = await adminDb().collection(COL.waitingRoom).doc(reqId).get().catch(() => null);
  if (!doc || !doc.exists) return NextResponse.json({ error: "not_found" }, { status: 404 });
  const data = doc.data() as WaitingRoomDoc;
  if (data.guestId && data.guestId !== guestId) {
    return NextResponse.json({ error: "forbidden" }, { status: 403 });
  }

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      let closed = false;
      const push = () => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`data: changed\n\n`));
        } catch {
          /* client gone */
        }
      };
      const off = wrSubscribe(`wr:${reqId}`, push);
      const ping = setInterval(() => {
        if (!closed) {
          try {
            controller.enqueue(encoder.encode(`: ping\n\n`));
          } catch {
            /* ignore */
          }
        }
      }, 25_000);
      controller.enqueue(encoder.encode(`data: connected\n\n`));
      req.signal.addEventListener("abort", () => {
        closed = true;
        clearInterval(ping);
        off();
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
