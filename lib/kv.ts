import { roomRedis } from "./room-state";

/**
 * Tiny Redis JSON cache for read-heavy, slowly-changing server lookups
 * (user role, host flag, batch info, room-for-batch). Server-internal only.
 * Staleness is bounded by TTL — pick per key.
 */
export async function kvGet<T>(key: string): Promise<T | null> {
  const raw = await roomRedis().get(key).catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export async function kvSet(key: string, value: unknown, ttlSeconds: number): Promise<void> {
  await roomRedis()
    .multi()
    .set(key, JSON.stringify(value))
    .expire(key, ttlSeconds)
    .exec()
    .catch(() => {});
}

export async function kvDel(prefix: string): Promise<void> {
  await roomRedis().del(prefix).catch(() => {});
}

/** Cached read-through helper. */
export async function kvWrap<T>(key: string, ttlSeconds: number, load: () => Promise<T>): Promise<T> {
  const hit = await kvGet<T>(key);
  if (hit !== null) return hit;
  const fresh = await load();
  await kvSet(key, fresh, ttlSeconds);
  return fresh;
}
