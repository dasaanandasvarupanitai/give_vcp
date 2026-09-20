import { randomUUID } from "crypto";
import { roomRedis } from "./room-state";

/**
 * Server-side room sessions. The browser holds ONLY an opaque HttpOnly
 * cookie (`rsid`); the LiveKit token itself lives in Redis and is handed to
 * the room page ONLY when the server's gate passes (identity valid, no open
 * readmission ticket). Revocation = delete the key — instant, server-side.
 */

const TTL_SECONDS = 6 * 60 * 60; // a class day, not a leakable 12h JWT lifetime
export const SESSION_COOKIE = "rsid";

export interface RoomSession {
  identity: string;
  room: string;
  role: string;
  token: string;
  url?: string;
  name?: string;
  /** RoomAuth snapshot (batchName, flags, hostEmail, ...) for client init. */
  snapshot?: Record<string, unknown>;
}

const key = (sid: string) => `rs:${sid}`;

export async function createSession(session: Omit<RoomSession, never>): Promise<string> {
  const sid = randomUUID();
  await roomRedis()
    .multi()
    .set(key(sid), JSON.stringify(session))
    .expire(key(sid), TTL_SECONDS)
    .exec()
    .catch(() => {});
  return sid;
}

export async function getSession(sid: string | undefined | null): Promise<RoomSession | null> {
  if (!sid) return null;
  const raw = await roomRedis().get(key(sid)).catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as RoomSession;
  } catch {
    return null;
  }
}

/** Revoke every session an identity holds for a room (kicks, denies). */
export async function revokeRoomSession(room: string, identity: string): Promise<void> {
  const r = roomRedis();
  // Sessions are indexed by sid; keep a reverse index per identity+room.
  const idxKey = `rsidx:${room}:${identity}`;
  const sids = await r.smembers(idxKey).catch(() => [] as string[]);
  if (sids.length) {
    await r.multi().del(...sids.map(key)).del(idxKey).exec().catch(() => {});
  }
}

export async function indexSession(room: string, identity: string, sid: string): Promise<void> {
  await roomRedis().sadd(`rsidx:${room}:${identity}`, sid).catch(() => {});
}
