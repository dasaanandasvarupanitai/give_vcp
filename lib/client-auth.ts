"use client";

import { getAuth, GoogleAuthProvider, signInWithPopup } from "firebase/auth";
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
 * failures come back as { ok: false, status: 0, data: { error } }. */
export async function api(
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<{ ok: boolean; status: number; data: any }> {
  const auth = getAuth(getFirebaseApp());
  const user = auth.currentUser;
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  try {
    if (user) headers.Authorization = `Bearer ${await user.getIdToken()}`;
    const res = await fetch(path, {
      method: options.method || "POST",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    let data: any = null;
    try {
      data = await res.json();
    } catch {
      /* non-JSON */
    }
    return { ok: res.ok, status: res.status, data };
  } catch (err: any) {
    return { ok: false, status: 0, data: { error: err?.message || "network_error" } };
  }
}

/**
 * Storage key version: bump to invalidate tokens stored by older builds
 * (e.g. entries created before the LiveKit URL/secret fixes).
 * localStorage (not sessionStorage) so a page refresh or browser restart
 * keeps the student in the room — like Zoom. Tokens expire after 12h and
 * the one-device lock still guards misuse.
 */
const ROOM_AUTH_KEY_PREFIX = "room_auth_v2_";

/** DEPRECATED — room entry now runs on HttpOnly cookie + server session. */
export function storeToken(room: string, payload: Record<string, unknown>) {
  localStorage.setItem(ROOM_AUTH_KEY_PREFIX + room, JSON.stringify(payload));
}

export function readToken<T = Record<string, unknown>>(room: string): T | null {
  const raw = localStorage.getItem(ROOM_AUTH_KEY_PREFIX + room);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}
