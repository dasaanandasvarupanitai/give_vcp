"use client";

import { getAuth, GoogleAuthProvider, signInWithPopup, signOut } from "firebase/auth";
import { useAuthState } from "react-firebase-hooks/auth";
import { getFirebaseApp } from "./firebase";

/**
 * Silent handoff: if the student already signed in to Google on the existing
 * portal (same Firebase project, same browser), useAuthState sees the session
 * with zero clicks. Only if there is no session do we offer a button.
 */
export function useFirebaseUser() {
  const [user, loading, error] = useAuthState(getAuth(getFirebaseApp()));
  return { user, loading, error };
}

export async function signInWithGoogle() {
  const auth = getAuth(getFirebaseApp());
  const provider = new GoogleAuthProvider();
  return signInWithPopup(auth, provider);
}

export async function signOutUser() {
  try {
    sessionStorage.removeItem("admin_cache_v1");
  } catch {
    /* ignore */
  }
  const auth = getAuth(getFirebaseApp());
  return signOut(auth);
}

/** Current Firebase ID token (for EventSource, which cannot send headers). */
export async function idToken(): Promise<string | null> {
  const auth = getAuth(getFirebaseApp());
  const u = auth.currentUser;
  if (!u) return null;
  try {
    return await u.getIdToken();
  } catch {
    return null;
  }
}

/** API fetch with the Firebase ID token attached. Never throws — network
 * * failures come back as { ok: false, status: 0, data: { error } }.
 * On 401 it force-refreshes the ID token once and retries — a sleeping or
 * long-lived tab can hold a stale token that the server correctly rejects. */
export async function api(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<{ ok: boolean; status: number; data: any }> {
  const auth = getAuth(getFirebaseApp());
  const doFetch = async (forceRefresh: boolean): Promise<Response | null> => {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    const user = auth.currentUser;
    if (user) {
      try {
        headers.Authorization = `Bearer ${await user.getIdToken(forceRefresh)}`;
      } catch {
        /* signed out mid-call — send without a token */
      }
    }
    try {
      return await fetch(path, {
        method: options.method || "POST",
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch {
      return null;
    }
  };
  let res = await doFetch(false);
  if (res && res.status === 401 && auth.currentUser) {
    res = await doFetch(true);
  }
  if (!res) return { ok: false, status: 0, data: { error: "network_error" } };
  let data: any = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON */
  }
  return { ok: res.ok, status: res.status, data };
}

/**
 * No token lives in localStorage/sessionStorage — room entry is decided
 * entirely by server gates (rsid HttpOnly session cookie + room-session /
 * enter / token routes). The old room_auth_v2_ local copy was removed:
 * nothing read it, and access credentials must never sit in the browser.
 */
