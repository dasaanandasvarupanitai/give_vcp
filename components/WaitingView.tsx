"use client";

import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client-auth";
import CameraArmer from "./CameraArmer";

/**
 * Waiting screen. Polls /api/waiting-room/status — resolved by IDENTITY
 * (email / guest cookie + room), so whichever ticket the host admits, the
 * waiter sees it. Guests (no Google session) are admitted with a handed-over
 * listener token; readmitted students re-run the normal token flow.
 */
export default function WaitingView({
  reqId,
  guestId,
  room,
  note: initialNote,
  forceArmer,
  onReknock,
}: {
  reqId: string;
  guestId?: string;
  room: string;
  /** Join page passes the context line ("not a batch student…") — shown in
   * the visible amber box until a poll changes the state. */
  note?: string;
  /** Camera-kick overlay passes this: show the turn-on button immediately,
   * not only after a successful status poll confirms the reason. */
  forceArmer?: boolean;
  /** Join page passes this so a denied guest can knock again without
   * re-opening the link. The in-class camera-kick overlay does not. */
  onReknock?: () => void;
}) {
  const [note, setNote] = useState(initialNote || "Waiting for the host to admit you…");
  const [ended, setEnded] = useState<{ batchId: string; type: string } | null>(null);
  const [isStudentTicket, setIsStudentTicket] = useState(false);
  const [dead, setDead] = useState<"" | "denied" | "not_found">("");
  const done = useRef(false);
  const tickRef = useRef<() => void>(() => {});

  useEffect(() => {
    if (!reqId) return;
    const tick = async () => {
      if (done.current) return;
      try {
        const qs = new URLSearchParams({ reqId, room });
        if (guestId) qs.set("guestId", guestId);
        // api() attaches the Firebase ID token when the visitor is signed in —
        // required for STUDENT tickets (server checks the email matches).
        // method GET is REQUIRED: api() defaults to POST and this route is
        // GET-only (a POST here 405s silently and the waiter waits forever).
        const res = await api(`/api/waiting-room/status?${qs.toString()}`, { method: "GET" });
        const data = (res.data || {}) as {
          status?: string;
          room?: string;
          token?: string;
          url?: string;
          role?: string;
          identity?: string;
          batchId?: string;
          type?: string;
          reason?: string;
        };
        if (data.status === "admitted") {
          done.current = true;
          const target = encodeURIComponent(data.room || room);
          if (data.token) {
            // Server hands the entry token over with the rsid session cookie
            // already set on this response — navigation carries both. The
            // raw token below is only the legacy guest handoff; the room
            // page's server gates decide entry, never the browser copy.
            window.location.href = `/room/${target}`;
          } else if ((data.role || "listener") === "listener") {
            // Session-cookie path (no token in the response).
            window.location.href = `/room/${target}`;
          } else {
            // Readmitted student: fresh full-role token via their session.
            window.location.href = `/room/${target}?authtoken=1`;
          }
        } else if (data.status === "waiting") {
          // Camera auto-return exists ONLY for camera-off kicks — a
          // host_removed ticket must wait for a fresh host admit.
          setIsStudentTicket(data.reason === "camera_off");
          setDead("");
        } else if (data.status === "ended") {
          done.current = true;
          setEnded({ batchId: data.batchId || "", type: data.type || "guest" });
        } else if (data.status === "denied") {
          setDead("denied");
          setNote("The host could not admit you right now. You can ask again.");
        } else if (data.status === "not_found") {
          setDead("not_found");
          setNote("This waiting request is no longer active.");
        }
      } catch {
        /* keep waiting */
      }
    };
    tickRef.current = () => {
      if (!done.current) void tick();
    };
    tick();
    const iv = setInterval(tick, 3000);
    return () => clearInterval(iv);
  }, [reqId, guestId, room]);

  // Instant wake: the server pushes "changed" over Redis pub/sub the moment
  // the host decides — admission lands in milliseconds, not on the next poll.
  useEffect(() => {
    if (!reqId) return;
    const qs = new URLSearchParams({ reqId });
    if (guestId) qs.set("guestId", guestId);
    const es = new EventSource(`/api/waiting-room/notify?${qs.toString()}`);
    es.onmessage = (ev) => {
      if (ev.data === "changed") tickRef.current();
    };
    es.onerror = () => es.close(); // poll fallback continues regardless
    return () => es.close();
  }, [reqId, guestId]);

  if (ended) {
    // Simple farewell for everyone — no links, no login.
    return (
      <div className="flex min-h-screen items-center justify-center bg-gradient-to-b from-slate-50 to-orange-50/70 p-6">
        <div className="card w-full max-w-md space-y-4 text-center shadow-xl">
          <img src="/logo.png" alt="Gauravani Institute" className="mx-auto h-16 w-16 rounded-full shadow-md ring-4 ring-orange-100" />
          <h2 className="text-xl font-bold text-slate-900">Hare Krishna</h2>
          <p className="text-sm font-medium text-orange-700">Please accept our respectful pranam.</p>
          <p className="text-xs text-slate-500">All glories to Srila Prabhupada.</p>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
            Thank you for joining the class. The class has ended — you can close this page now.
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-gradient-to-b from-slate-50 to-orange-50/70 p-6">
      <div className="card w-full max-w-md space-y-5 text-center shadow-xl">
        {/* Temple bell divider + institute logo */}
        <div className="relative">
          <img
            src="/logo.png"
            alt="Gauravani Institute"
            className="mx-auto h-20 w-20 rounded-full shadow-lg ring-4 ring-orange-100"
          />
          <span className="absolute -bottom-1 left-1/2 h-2 w-2 -translate-x-1/2 animate-pulse rounded-full bg-amber-500" />
        </div>

        <div className="space-y-1">
          <h2 className="text-xl font-bold text-slate-900">Hare Krishna</h2>
          <p className="text-sm font-medium text-orange-700">Please accept our respectful pranam.</p>
          <p className="text-xs text-slate-500">All glories to Srila Prabhupada.</p>
        </div>

        <div className="space-y-1 border-t border-slate-100 pt-4">
          <p className="text-xs font-semibold uppercase tracking-wide text-slate-400">Waiting Room</p>
          {/* The waiting message — kept in a warm, clearly visible color. */}
          <p className="text-sm font-medium text-amber-700">{note}</p>
          <div className="mx-auto mt-2 flex w-fit items-center gap-1.5" aria-hidden>
            <span className="h-2 w-2 animate-bounce rounded-full bg-amber-500 [animation-delay:0ms]" />
            <span className="h-2 w-2 animate-bounce rounded-full bg-amber-500 [animation-delay:150ms]" />
            <span className="h-2 w-2 animate-bounce rounded-full bg-amber-500 [animation-delay:300ms]" />
          </div>
        </div>

        {isStudentTicket && reqId && !dead && <CameraArmer reqId={reqId} room={room} />}
        {forceArmer && !isStudentTicket && reqId && !dead && <CameraArmer reqId={reqId} room={room} />}
        {dead && onReknock && (
          <button className="btn-ghost mt-2" onClick={onReknock}>
            Ask again
          </button>
        )}
      </div>
    </div>
  );
}
