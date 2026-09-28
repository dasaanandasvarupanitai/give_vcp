"use client";

import { useEffect, useRef, useState } from "react";
import { api, storeToken } from "@/lib/client-auth";
import CameraArmer from "./CameraArmer";

/**
 * Waiting screen. Polls /api/waiting-room/status.
 * Guests (no Google session) are admitted with a handed-over listener token —
 * stored via the SAME localStorage key the room page reads (room_auth_v2_).
 * Readmitted students (camera kick) simply re-run the normal token flow.
 */
export default function WaitingView({
  reqId,
  guestId,
  room,
  forceArmer,
  onReknock,
}: {
  reqId: string;
  guestId?: string;
  room: string;
  /** Camera-kick overlay passes this: show the turn-on button immediately,
   * not only after a successful status poll confirms the reason. */
  forceArmer?: boolean;
  /** Join page passes this so a denied guest can knock again without
   * re-opening the link. The in-class camera-kick overlay does not. */
  onReknock?: () => void;
}) {
  const [note, setNote] = useState("Waiting for the host to admit you…");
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
        const qs = new URLSearchParams({ reqId });
        if (guestId) qs.set("guestId", guestId);
        // api() attaches the Firebase ID token when the visitor is signed in —
        // required for STUDENT tickets (server checks the email matches).
        const res = await api(`/api/waiting-room/status?${qs.toString()}`);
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
            // PROVEN path: store the handed-over token and walk in. Works for
            // guests (listener/guest role) — the cookie session rides along.
            storeToken(data.room || room, {
              token: data.token,
              url: data.url,
              role: data.role || "listener",
              identity: data.identity || guestId || "",
            });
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
          setNote("The host denied your request.");
        } else if (data.status === "not_found") {
          setDead("not_found");
          setNote("This waiting request no longer exists.");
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
      <div className="card mx-auto max-w-md space-y-3 text-center">
        <h2 className="text-lg font-bold">Hare Krishna! All glories to Srila Prabhupada!</h2>
        <p className="text-sm text-slate-600">Thank You for joining the class.</p>
        <p className="text-xs text-slate-400">You can close this page now.</p>
      </div>
    );
  }

  return (
    <div className="card mx-auto max-w-md space-y-3 text-center">
      <div className="mx-auto h-10 w-10 animate-pulse rounded-full bg-indigo-600" />
      <h2 className="mb-1 text-lg font-semibold">Waiting Room</h2>
      <p className="text-sm text-slate-400">{note}</p>
      {isStudentTicket && reqId && !dead && <CameraArmer reqId={reqId} />}
      {forceArmer && !isStudentTicket && reqId && !dead && <CameraArmer reqId={reqId} />}
      {dead && onReknock && (
        <button className="btn-ghost mt-2" onClick={onReknock}>
          Ask again
        </button>
      )}
    </div>
  );
}
