"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import ClientOnly from "@/components/ClientOnly";
import WaitingView from "@/components/WaitingView";
import { api, signInWithGoogle, useFirebaseUser } from "@/lib/client-auth";

/**
 * /join?room=X   — unique per-meeting link (Zoom-style)
 *
 * Flow: require ?room= -> silent Google session check -> batch verification
 * (resolved from Rooms/{room}) -> token -> room.
 * Guests fall to the "Others" waiting room; camera-kicked students to the
 * "Student" waiting list. Old/fixed ?batch=-only links are rejected so every
 * class requires the fresh link shared by the teacher.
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
  const { user, loading: authLoading } = useFirebaseUser();
  const [phase, setPhase] = useState<
    "checking" | "need_signin" | "waiting" | "error" | "blocked"
  >("checking");
  const [message, setMessage] = useState("");
  const [waiting, setWaiting] = useState<{ reqId: string; guestId?: string; room: string } | null>(
    null
  );
  const [kickReason, setKickReason] = useState("");
  const [guestName, setGuestName] = useState("");

  const batchId = params.get("batch") || "";
  const roomParam = (params.get("room") || "").trim();

  const enterRoom = useCallback(
    (room: string, batch: string) => {
      const qs = new URLSearchParams({ authtoken: "1" });
      if (batch) qs.set("batch", batch);
      // Hard replace avoids leaving /join or Next.js router cache entries
      // behind /room/[roomName] when the class later ends.
      window.location.replace(`/room/${encodeURIComponent(room)}?${qs.toString()}`);
    },
    []
  );

  const fetchToken = useCallback(
    async (room: string, batch: string) => {
      const res = await api("/api/token", { body: { room, batchId: batch } });
      if (res.ok) {
        // Entry credential = the rsid HttpOnly session cookie set by this
        // response. Nothing token-like is kept in the browser.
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
      setMessage(res.data.detail || res.data.error || "Could not get a class token.");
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
        setMessage("This meeting link has ended or is not live right now.");
        setPhase("error");
        return;
      }
      if (req.status === 409 && req.data.error === "already_enrolled") {
        // Backstop: the roster says this person IS a student — enter directly.
        await fetchToken(room, req.data.batchId || batch);
        return;
      }
      setMessage(req.data.detail || "Could not join the waiting room.");
      setPhase("error");
    },
    [fetchToken]
  );

  // Name-only entry from the card below: no Google account needed.
  const guestKnock = useCallback(
    async (name: string) => {
      if (!roomParam) return;
      setMessage("");
      const req = await api("/api/waiting-room/request", {
        body: { room: roomParam, batchId, name },
      });
      if (req.ok) {
        setMessage("The host will verify your guest listener identity and admit you.");
        setWaiting({
          reqId: req.data.reqId as string,
          guestId: req.data.guestId as string | undefined,
          room: (req.data.room as string) || roomParam,
        });
        setPhase("waiting");
        return;
      }
      if (req.status === 403 && req.data.error === "no_live_class") {
        setMessage("This meeting link has ended or is not live right now.");
        return;
      }
      if (req.status === 429) {
        setMessage("Too many requests — please wait a minute and try again.");
        return;
      }
      setMessage(req.data.detail || "Could not join the waiting room. Please try again.");
    },
    [roomParam, batchId]
  );

  const doGoogleSignIn = useCallback(async () => {
    setMessage("");
    try {
      await signInWithGoogle();
    } catch (e) {
      const code = (e as { code?: string })?.code || "";
      setMessage(
        code === "auth/popup-blocked"
          ? "The sign-in popup was blocked. Allow popups for this site, or use the guest listener option below."
          : code === "auth/unauthorized-domain"
            ? "Google sign-in is not available on this address. Use the guest listener option below."
            : "Google sign-in failed. Please try again, or use the guest listener option below."
      );
    }
  }, []);

  const runFlow = useCallback(async () => {
    if (!roomParam) {
      setMessage("Please use the meeting link shared by your teacher for today's class.");
      setPhase("error");
      return;
    }
    if (!user) {
      setPhase("need_signin");
      return;
    }
    setPhase("checking");
    const check = await api("/api/auth-check", { body: { batchId, room: roomParam } });
    if (!check.ok) {
      setMessage("Sign-in verification failed. Please try again.");
      setPhase("error");
      return;
    }
    const info = check.data as AuthCheck;
    // The server resolves the batch from Rooms/{room} — always trust its answer.
    const effBatch = info.batchId || batchId;

    if (info.status === "host" || info.status === "student") {
      await fetchToken(roomParam, effBatch);
      return;
    }

    // Guest → "Others" waiting room.
    setMessage(
      "You're not a batch student. The host will verify your guest listener identity and admit you."
    );
    await knock(roomParam, effBatch, info.name || user.displayName || "Guest");
  }, [user, batchId, roomParam, fetchToken, knock]);

  // Kick off once the Firebase session settles.
  useEffect(() => {
    if (!roomParam) {
      setMessage("Please use the meeting link shared by your teacher for today's class.");
      setPhase("error");
      return;
    }
    if (authLoading) return;
    if (!user) {
      setPhase("need_signin");
      return;
    }
    runFlow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user, roomParam]);

  const reknock = useCallback(async () => {
    if (!waiting) return;
    const room = waiting.room;
    const name = user?.displayName || guestName.trim() || "Guest";
    setWaiting(null);
    await knock(room, batchId, name);
  }, [waiting, user, guestName, knock, batchId]);

  if (phase === "waiting" && waiting) {
    return (
      <WaitingView
        reqId={waiting.reqId}
        guestId={waiting.guestId}
        room={waiting.room}
        note={message}
        forceArmer={kickReason === "camera_off"}
        onReknock={reknock}
      />
    );
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] p-6">
      <div className="card w-full max-w-md space-y-4 text-center">
        <img
          src="/logo.png"
          alt="Gauravani Institute"
          className="mx-auto h-14 w-14 rounded-2xl border border-[#EAE2D3] object-cover shadow-sm"
        />
        <h1 className="text-xl font-bold text-[#2C241B]">Join class</h1>

        {phase === "checking" && <p className="text-sm text-[#7A6E5D]">Checking your enrollment…</p>}

        {phase === "need_signin" && (
          <>
            <p className="text-sm text-[#7A6E5D]">
              No active Google session found in this browser. Sign in once to continue.
            </p>
            <button className="btn-primary w-full py-2.5" onClick={() => doGoogleSignIn()}>
              Continue with Google
            </button>
            {roomParam && (
              <div className="mt-4 w-full border-t border-[#EAE2D3] pt-4">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-[#8A7D6B]">
                  Or join as a guest listener
                </p>
                <input
                  className="input mb-2"
                  placeholder="Your name"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                />
                <button
                  className="btn-secondary w-full"
                  onClick={() => guestKnock(guestName.trim() || "Guest")}
                >
                  Ask to listen
                </button>
              </div>
            )}
            {message && <p className="text-sm text-red-600">{message}</p>}
          </>
        )}

        {(phase === "error" || phase === "blocked") && (
          <p className="text-sm font-medium text-red-600">{message}</p>
        )}
      </div>
    </div>
  );
}

export default function JoinPage() {
  return (
    <ClientOnly>
      <Suspense fallback={<div className="p-6 text-center text-[#7A6E5D]">Loading…</div>}>
        <JoinInner />
      </Suspense>
    </ClientOnly>
  );
}
