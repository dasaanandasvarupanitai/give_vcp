import { roomRedis } from "./room-state";

/**
 * Fixed-window rate limiter on Redis (INCR + EXPIRE). One round trip per
 * check. Fails OPEN: if Redis is down we never block a classroom action —
 * availability beats throttling for a live class.
 */
export async function rateLimit(bucket: string, limit: number, windowSec: number): Promise<boolean> {
  try {
    const r = roomRedis();
    const k = `rl:${bucket}`;
    const n = await r.incr(k);
    if (n === 1) await r.expire(k, windowSec).catch(() => {});
    return n <= limit;
  } catch {
    return true;
  }
}
