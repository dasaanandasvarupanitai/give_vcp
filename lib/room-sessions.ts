import { randomUUID } from "crypto";
import { roomRedis } from "./room-state";

/**
 * Server-side room sessions. The browser holds ONLY an opaque HttpOnly
 * cookie (`rsid`); the LiveKit token itself lives in Redis and is handed to
 * the room page ONLY when the server's gate passes (identity valid, no open
 * readmission ticket). Revocation = delete the key — instant, server-side.
 */

// Aligned with the LiveKit JWT TTL (4h, lib/livekit.ts) — a longer-lived
// session would hand out expired tokens after the JWT dies mid-class.
const TTL_SECONDS = 4 * 60 * 60;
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

/**
 * Redis failure THROWS — the caller must 503, not hand the browser a cookie
 * for a session that was never stored (that 403-loops the room gate forever).
 */
export async function createSession(session: Omit<RoomSession, never>): Promise<string> {
  const sid = randomUUID();
  await roomRedis()
    .multi()
    .set(key(sid), JSON.stringify(session))
    .expire(key(sid), TTL_SECONDS)
    .exec();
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
  const idxKey = `rsidx:${room}:${identity}`;
  // The set must die with the sessions it points at — unbounded growth.
  await roomRedis().multi().sadd(idxKey, sid).expire(idxKey, TTL_SECONDS).exec().catch(() => {});
}

/** Revoke EVERY session for a room (called on end_class so Back/refresh cannot pass). */
export async function revokeAllRoomSessions(room: string): Promise<void> {
  const r = roomRedis();
  const pattern = `rsidx:${room}:*`;
  let cursor = "0";
  do {
    const [next, idxKeys] = await r.scan(cursor, "MATCH", pattern, "COUNT", 100);
    cursor = next;
    if (idxKeys.length) {
      const sidsNested = await Promise.all(idxKeys.map((k) => r.smembers(k).catch(() => [] as string[])));
      const allSids = sidsNested.flat();
      const tx = r.multi();
      if (allSids.length) tx.del(...allSids.map(key));
      tx.del(...idxKeys);
      await tx.exec().catch(() => {});
    }
  } while (cursor !== "0");
}
