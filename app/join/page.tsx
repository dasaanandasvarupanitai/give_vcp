"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import ClientOnly from "@/components/ClientOnly";
import WaitingView from "@/components/WaitingView";
import { api, storeToken, useFirebaseUser } from "@/lib/client-auth";

/**
 * /join?batch=BatchA   — permanent batch link
 * /join?room=X         — direct room link
 *
 * Flow: silent Google session check -> batch verification -> token -> room.
 * Guests fall to the "Others" waiting room; camera-kicked students to the
 * "Student" waiting list. There is NO login page: students arrive already
 * signed-in from the portal; a browser with no session gets the farewell
 * card (thank-you texts only, per product decision).
 */

interface AuthCheck {
  status: "host" | "student" | "guest" | "signed_out";
  reason?: string;
  email?: string;
  name?: string;
  currentRoom?: string;
  batchId?: string;
}

function JoinInner() {
  const params = useSearchParams();
  const router = useRouter();
  const { user, loading: authLoading } = useFirebaseUser();
  const [phase, setPhase] = useState<"checking" | "waiting" | "error" | "blocked">("checking");
  const [message, setMessage] = useState("");
  const [waiting, setWaiting] = useState<{ reqId: string; guestId?: string; room: string } | null>(
    null
  );
  const [kickReason, setKickReason] = useState("");

  const batchId = params.get("batch") || "";
  const roomParam = params.get("room") || "";

  const enterRoom = useCallback(
    (room: string, batch: string) => {
      router.push(
        `/room/${encodeURIComponent(room)}?batch=${encodeURIComponent(batch)}&authtoken=1`
      );
    },
    [router]
  );

  const fetchToken = useCallback(
    async (room: string, batch: string) => {
      const res = await api("/api/token", { body: { room, batchId: batch } });
      if (res.ok) {
        // Primary entry = HttpOnly session cookie. The local copy is a
        // FALLBACK for browsers where the cookie path misbehaves; server
        // gates (token route + webhook bounce) still protect the class.
        storeToken(room, res.data);
        enterRoom(room, batch);
        return true;
      }
      if (res.status === 403 && res.data.error === "awaiting_readmission") {
        setWaiting({ reqId: res.data.reqId, room });
        setKickReason(res.data.kickReason || "camera_off");
        setPhase("waiting");
        setMessage(
          res.data.kickReason === "host_removed"
            ? 'The host removed you from this class. Press "Ask again" to request re-entry.'
            : "You were removed for keeping your camera off. Turn it on to return, or wait for the host to readmit you."
        );
        return true;
      }
      if (res.status === 409) {
        setPhase("blocked");
        setMessage(res.data.detail || "This account is already in a class on another device.");
        return true;
      }
      if (res.status === 401) return false; // token expired — re-run flow
      setMessage(res.data.error || "Could not get a class token.");
      setPhase("error");
      return true;
    },
    [enterRoom]
  );

  const knock = useCallback(
    async (room: string, batch: string, name: string) => {
      const req = await api("/api/waiting-room/request", { body: { room, batchId: batch, name } });
      if (req.ok) {
        setWaiting({
          reqId: req.data.reqId as string,
          guestId: req.data.guestId as string | undefined,
          room,
        });
        setPhase("waiting");
        return;
      }
      if (req.status === 403 && req.data.error === "no_live_class") {
        setMessage("No class is live right now. Please wait for your teacher.");
        setPhase("error");
        return;
      }
      if (req.status === 409 && req.data.error === "already_enrolled") {
        // Backstop: the roster says this person IS a student — enter directly.
        await fetchToken(room, req.data.batchId || batch);
        return;
      }
      setMessage("Could not join the waiting room.");
      setPhase("error");
    },
    [user, fetchToken]
  );

  const runFlow = useCallback(async () => {
    if (!user) return; // signed-out browsers render the farewell card
    setPhase("checking");
    const check = await api("/api/auth-check", { body: { batchId, room: roomParam } });
    if (!check.ok) {
      setMessage("Sign-in verification failed. Please try again.");
      setPhase("error");
      return;
    }
    const info = check.data as AuthCheck;
    // The server resolves the batch even on room links (?room=X with no
    // ?batch=) — always trust its answer over the URL param.
    const effBatch = info.batchId || batchId;

    if (info.status === "host" || info.status === "student") {
      const room = roomParam || info.currentRoom || "";
      if (!room) {
        // Host with no live room yet — send to admin to start one.
        if (info.status === "host") {
          router.push("/admin");
          return;
        }
        setMessage("No class is live for this batch right now. Please wait for your teacher.");
        setPhase("error");
        return;
      }
      await fetchToken(room, effBatch);
      return;
    }

    // Guest → "Others" waiting room.
    const room = roomParam || info.currentRoom || "";
    if (!room) {
      setMessage("No class is live for this batch right now. Please wait for your teacher.");
      setPhase("error");
      return;
    }
    setMessage("You're not on this batch's roster. The host can admit you.");
    await knock(room, effBatch, info.name || user.displayName || "Guest");
  }, [user, batchId, roomParam, router, fetchToken, knock]);

  // Kick off once the Firebase session settles.
  useEffect(() => {
    if (authLoading) return;
    if (!user) return; // farewell card below — no login page exists
    runFlow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user]);

  // "Ask again" from a denied/ended waiting screen: start a fresh knock —
  // the host decides again. No ticket state lives in the browser; the server
  // is the source of truth (HttpOnly cookie for guests, email for students).
  const reknock = useCallback(async () => {
    if (!waiting || !user) return;
    const room = waiting.room;
    setWaiting(null);
    await knock(room, batchId, user.displayName || "Guest");
  }, [waiting, user, knock, batchId]);

  if (phase === "waiting" && waiting) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        {message && <p className="mb-4 text-center text-sm text-amber-400">{message}</p>}
        <WaitingView
          reqId={waiting.reqId}
          guestId={waiting.guestId}
          room={waiting.room}
          forceArmer={kickReason === "camera_off"}
          onReknock={reknock}
        />
      </div>
    );
  }

  // No login page exists. A browser with no Google session (kicked student
  // on a fresh device, stray link, ended class) sees the farewell texts only.
  if (!authLoading && !user) {
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center p-6 text-center">
        <div className="card space-y-3">
          <h2 className="text-lg font-bold">Hare Krishna! All glories to Srila Prabhupada!</h2>
          <p className="text-sm text-slate-600">Thank You for joining the class.</p>
          <p className="text-xs text-slate-400">You can close this page now.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-2xl font-bold">Join class</h1>

      {phase === "checking" && <p className="text-slate-400">Checking your enrollment…</p>}

      {(phase === "error" || phase === "blocked") && (
        <p className="text-sm text-rose-400">{message}</p>
      )}
    </div>
  );
}

export default function JoinPage() {
  return (
    <ClientOnly>
      <Suspense fallback={<div className="p-6 text-center text-slate-400">Loading…</div>}>
        <JoinInner />
      </Suspense>
    </ClientOnly>
  );
}
