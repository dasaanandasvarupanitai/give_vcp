"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import ClientOnly from "@/components/ClientOnly";
import WaitingView from "@/components/WaitingView";
import { api, signInWithGoogle, storeToken, useFirebaseUser } from "@/lib/client-auth";

/**
 * /join?batch=BatchA   — permanent batch link
 * /join?room=X         — direct room link
 *
 * Flow: silent Google session check -> batch verification -> token -> room.
 * Guests fall to the "Others" waiting room; camera-kicked students to the
 * "Student" waiting list.
 */

interface AuthCheck {
  status: "host" | "student" | "guest" | "signed_out";
  reason?: string;
  email?: string;
  name?: string;
  currentRoom?: string;
}

function JoinInner() {
  const params = useSearchParams();
  const router = useRouter();
  const { user, loading: authLoading } = useFirebaseUser();
  const [phase, setPhase] = useState<"checking" | "need_signin" | "waiting" | "error" | "blocked">(
    "checking"
  );
  const [message, setMessage] = useState("");
  const [waiting, setWaiting] = useState<{ reqId: string; guestId?: string; room: string } | null>(
    null
  );
  const [guestName, setGuestName] = useState("");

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
        setPhase("waiting");
        setMessage("You were removed for keeping your camera off. The host can readmit you.");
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

  const runFlow = useCallback(async () => {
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
      await fetchToken(room, batchId);
      return;
    }

    // Guest → "Others" waiting room.
    const room = roomParam || info.currentRoom || "";
    if (!room) {
      setMessage("No class is live for this batch right now. Please wait for your teacher.");
      setPhase("error");
      return;
    }
    setMessage("You're not on this batch's roster. The host can admit you as a listener.");
    const req = await api("/api/waiting-room/request", {
      body: { room, batchId, name: info.name || guestName },
    });
    if (req.ok) {
      setWaiting({ reqId: req.data.reqId, guestId: req.data.guestId, room });
      setPhase("waiting");
    } else {
      setMessage("Could not join the waiting room.");
      setPhase("error");
    }
  }, [user, batchId, roomParam, router, fetchToken, guestName]);

  // Kick off once the Firebase session settles.
  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setPhase("need_signin");
      return;
    }
    runFlow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user]);

  if (phase === "waiting" && waiting) {
    return (
      <div className="mx-auto max-w-2xl p-6">
        {message && <p className="mb-4 text-center text-sm text-amber-400">{message}</p>}
        <WaitingView reqId={waiting.reqId} guestId={waiting.guestId} room={waiting.room} />
      </div>
    );
  }

  return (
    <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-2xl font-bold">Join class</h1>

      {phase === "checking" && <p className="text-slate-400">Checking your enrollment…</p>}

      {phase === "need_signin" && (
        <>
          <p className="text-slate-400">
            No active Google session found in this browser. Sign in once to continue.
          </p>
          <button className="btn-primary" onClick={() => signInWithGoogle()}>
            Continue with Google
          </button>
          {roomParam && (
            <>
              <div className="mt-6 w-full border-t border-slate-800 pt-4">
                <p className="mb-2 text-xs uppercase tracking-wide text-slate-500">
                  Or join as a guest listener
                </p>
                <input
                  className="input mb-2"
                  placeholder="Your name"
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                />
                <button
                  className="btn-ghost w-full"
                  onClick={async () => {
                    const req = await api("/api/waiting-room/request", {
                      body: { room: roomParam, batchId, name: guestName || "Guest" },
                    });
                    if (req.ok) {
                      setWaiting({
                        reqId: req.data.reqId,
                        guestId: req.data.guestId,
                        room: roomParam,
                      });
                      setPhase("waiting");
                    }
                  }}
                >
                  Ask to listen
                </button>
              </div>
            </>
          )}
        </>
      )}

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
