import { roomRedis } from "./room-state";
import { batchRoster } from "./portal";

/**
 * Server-side roster cache (Redis) — the batch's active students are loaded
 * ONCE per class and every enrollment check reads from it. ZERO Firestore
 * reads per join. Security properties:
 *  - lives only on our server (Redis is docker-internal + loopback, never exposed)
 *  - READ-ONLY mirror: nothing is ever written back to the portal from here
 *  - staleness is hard-bounded: 5-minute TTL + wiped at class end, so a
 *    student dropped from the batch loses access within 5 minutes.
 */

const TTL_SECONDS = 5 * 60;

export interface RosterStudent {
  id: string;
  uid: string;
  email: string;
  name: string;
}

const key = (batchId: string) => `roster:${batchId}`;

export async function getRoster(batchId: string): Promise<RosterStudent[]> {
  if (!batchId) return [];
  const r = roomRedis();
  const raw = await r.get(key(batchId)).catch(() => null);
  if (raw) {
    try {
      return JSON.parse(raw) as RosterStudent[];
    } catch {
      /* fall through to reload */
    }
  }
  const roster = (await batchRoster(batchId).catch(() => [])) as RosterStudent[];
  await r.multi().set(key(batchId), JSON.stringify(roster)).expire(key(batchId), TTL_SECONDS).exec().catch(() => {});
  return roster;
}

/** Enrollment check from cache — the per-join Firestore reads are gone. */
export async function isEnrolledCached(email: string, uid: string, batchId: string): Promise<boolean> {
  if (!batchId) return false;
  const roster = await getRoster(batchId);
  const e = (email || "").toLowerCase();
  return roster.some((s) => (s.email || "").toLowerCase() === e || (!!uid && s.uid === uid));
}

/** Pre-warm at class start (room create). */
export async function warmRoster(batchId: string): Promise<void> {
  if (!batchId) return;
  await getRoster(batchId).catch(() => {});
}

/** Wipe at class end — nothing about the batch lingers on the server. */
export async function dropRoster(batchId: string): Promise<void> {
  if (!batchId) return;
  await roomRedis().del(key(batchId)).catch(() => {});
}
