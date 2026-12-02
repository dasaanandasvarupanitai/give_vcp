"use client";

import { Suspense, useCallback, useEffect, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import ClientOnly from "@/components/ClientOnly";
import WaitingView from "@/components/WaitingView";
import { api, signInWithGoogle, useFirebaseUser } from "@/lib/client-auth";

/**
 * /join?batch=BatchA   — permanent batch link
 * /join?room=X         — direct room link
 *
 * Flow: silent Google session check -> batch verification -> token -> room.
 * Guests fall to the "Others" waiting room; camera-kicked students to the
 * "Student" waiting list. A browser with NO session gets the entry card
 * ("Continue with Google" + name-only guest listener) — never a dead end:
 * guests arrive on arbitrary devices that have never signed in here.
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

  // Name-only entry from the card below: no Google account needed. Works for
  // room links AND batch links — the server resolves the batch's live room
  // and returns it, so WaitingView polls the right room.
  const guestKnock = useCallback(
    async (name: string) => {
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
        setMessage("No class is live right now. Please wait for your teacher.");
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

  // On success the useEffect above sees the new user and continues the flow.
  // On failure stay on the entry card with a helpful line — the name-only
  // guest option below always remains as the no-dead-end fallback.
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
    if (!user) {
      setPhase("need_signin"); // entry card below — Google or name-only guest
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
    setMessage("You're not a batch student. The host will verify your guest listener identity and admit you.");
    await knock(room, effBatch, info.name || user.displayName || "Guest");
  }, [user, batchId, roomParam, router, fetchToken, knock]);

  // Kick off once the Firebase session settles.
  useEffect(() => {
    if (authLoading) return;
    if (!user) {
      setPhase("need_signin"); // no session in this browser — entry card
      return;
    }
    runFlow();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authLoading, user]);

  // "Ask again" from a denied/ended waiting screen: start a fresh knock —
  // the host decides again. No ticket state lives in the browser; the server
  // is the source of truth (HttpOnly cookie for guests, email for students).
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
    <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 p-6 text-center">
      <h1 className="text-2xl font-bold">Join class</h1>

      {phase === "checking" && <p className="text-slate-400">Checking your enrollment…</p>}

      {phase === "need_signin" && (
        <>
          <p className="text-slate-400">
            No active Google session found in this browser. Sign in once to continue.
          </p>
          <button className="btn-primary" onClick={() => doGoogleSignIn()}>
            Continue with Google
          </button>
          {(roomParam || batchId) && (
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
                onClick={() => guestKnock(guestName.trim() || "Guest")}
              >
                Ask to listen
              </button>
            </div>
          )}
          {message && <p className="text-sm text-rose-400">{message}</p>}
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
