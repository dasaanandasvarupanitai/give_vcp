import Redis from "ioredis";

/**
 * Redis pub/sub for instant in-class events (waiting-room admissions etc.).
 * Two dedicated connections: publishing is fire-and-forget; the subscriber
 * dispatches to per-channel handler sets held on globalThis so it survives
 * Next.js route module isolation and works across app replicas later.
 */

const URL = process.env.REDIS_URL || "redis://redis:6379";

type Handler = (message: string) => void;

const g = globalThis as unknown as {
  __wrPub?: Redis;
  __wrSub?: Redis;
  __wrHandlers?: Map<string, Set<Handler>>;
};
g.__wrHandlers ??= new Map();

function pub(): Redis {
  if (!g.__wrPub) {
    g.__wrPub = new Redis(URL, { lazyConnect: false, maxRetriesPerRequest: 2 });
    g.__wrPub.on("error", (e) => console.error("[realtime pub]", e.message));
  }
  return g.__wrPub;
}

function sub(): Redis {
  if (!g.__wrSub) {
    g.__wrSub = new Redis(URL, { lazyConnect: false, maxRetriesPerRequest: 2 });
    g.__wrSub.on("error", (e) => console.error("[realtime sub]", e.message));
    g.__wrSub.on("message", (channel, message) => {
      const set = g.__wrHandlers!.get(channel);
      if (set) set.forEach((h) => h(message));
    });
  }
  return g.__wrSub;
}

export function wrPublish(channel: string, message: string): void {
  pub().publish(channel, message).catch(() => {});
}

/** Idempotent subscribe; returns an unsubscribe function. */
export function wrSubscribe(channel: string, handler: Handler): () => void {
  let set = g.__wrHandlers!.get(channel);
  if (!set) {
    set = new Set();
    g.__wrHandlers!.set(channel, set);
    sub()
      .subscribe(channel)
      .catch((e) => console.error("[realtime sub] subscribe failed", e.message));
  }
  set.add(handler);
  return () => {
    set!.delete(handler);
  };
}
