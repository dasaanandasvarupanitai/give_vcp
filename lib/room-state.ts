import Redis from "ioredis";

/**
 * Server-authoritative in-meeting state (chat log, raised hands, spotlight,
 * policy flags) kept in Redis — the same Redis the LiveKit stack already
 * runs. ZERO Firestore reads/writes during class; the chat transcript is
 * archived to Firestore ONCE at class end (single write).
 *
 * Key layout per room (all expire after 24h of no writes):
 *   chat:<room>      LIST of ChatMsg JSON (capped 500)
 *   hands:<room>     HASH identity -> "1" | "0"
 *   g:spotlight:<room>  JSON string[]
 *   g:flags:<room>      JSON {autoMute, allowUnmute, allowShare}
 */

const CHAT_CAP = 500;
const TTL_SECONDS = 24 * 60 * 60;

const g = globalThis as { __roomRedis?: Redis };

export function roomRedis(): Redis {
  if (!g.__roomRedis) {
    g.__roomRedis = new Redis(process.env.REDIS_URL || "redis://redis:6379", {
      lazyConnect: false,
      maxRetriesPerRequest: 2,
    });
    g.__roomRedis.on("error", (err) => console.error("[redis]", err.message));
  }
  return g.__roomRedis;
}

export interface RoomStateSnapshot {
  chat: unknown[];
  hands: Record<string, boolean>;
  spotlight: string[];
  flags: Record<string, boolean> | null;
}

export async function appendChat(room: string, msg: unknown): Promise<void> {
  const r = roomRedis();
  const key = `chat:${room}`;
  await r
    .multi()
    .rpush(key, JSON.stringify(msg))
    .ltrim(key, -CHAT_CAP, -1)
    .expire(key, TTL_SECONDS)
    .exec();
}

export async function setHand(room: string, identity: string, raised: boolean): Promise<void> {
  const r = roomRedis();
  await r.multi().hset(`hands:${room}`, identity, raised ? "1" : "0").expire(`hands:${room}`, TTL_SECONDS).exec();
}

export async function setStaff(room: string, ids: string[]): Promise<void> {
  const r = roomRedis();
  await r.multi().set(`g:staff:${room}`, JSON.stringify(ids)).expire(`g:staff:${room}`, TTL_SECONDS).exec().catch(() => {});
}

export async function getStaff(room: string): Promise<string[]> {
  const r = roomRedis();
  const raw = await r.get(`g:staff:${room}`).catch(() => null);
  if (raw) {
    try {
      return JSON.parse(raw) as string[];
    } catch {
      /* fall through */
    }
  }
  return [];
}

export async function setSpotlight(room: string, ids: string[]): Promise<void> {
  const r = roomRedis();
  await r.multi().set(`g:spotlight:${room}`, JSON.stringify(ids)).expire(`g:spotlight:${room}`, TTL_SECONDS).exec();
}

export async function setFlags(room: string, flags: Record<string, boolean>): Promise<void> {
  const r = roomRedis();
  await r.multi().set(`g:flags:${room}`, JSON.stringify(flags)).expire(`g:flags:${room}`, TTL_SECONDS).exec();
}

export async function getRoomState(room: string): Promise<RoomStateSnapshot> {
  const r = roomRedis();
  const [chatRows, handRows, spotlightRaw, flagsRaw] = await Promise.all([
    r.lrange(`chat:${room}`, 0, -1),
    r.hgetall(`hands:${room}`),
    r.get(`g:spotlight:${room}`),
    r.get(`g:flags:${room}`),
  ]);
  const hands: Record<string, boolean> = {};
  for (const [id, v] of Object.entries(handRows || {})) hands[id] = v === "1";
  let flags: Record<string, boolean> | null = null;
  try {
    flags = flagsRaw ? (JSON.parse(flagsRaw) as Record<string, boolean>) : null;
  } catch {
    /* ignore */
  }
  let spotlight: string[] = [];
  try {
    spotlight = spotlightRaw ? (JSON.parse(spotlightRaw) as string[]) : [];
  } catch {
    /* ignore */
  }
  const chat = (chatRows || []).map((row) => {
    try {
      return JSON.parse(row);
    } catch {
      return null;
    }
  }).filter(Boolean);
  return { chat, hands, spotlight, flags };
}

/** Read the chat transcript (for archive) and wipe all room state. */
export async function drainRoomState(room: string): Promise<unknown[]> {
  const chat = await readChatLog(room);
  await wipeRoomState(room);
  return chat;
}

/** Read-only: the full chat transcript without deleting anything. */
export async function readChatLog(room: string): Promise<unknown[]> {
  const r = roomRedis();
  const chatRows = await r.lrange(`chat:${room}`, 0, -1).catch(() => [] as string[]);
  return (chatRows || [])
    .map((row) => {
      try {
        return JSON.parse(row);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
}

/** Wipe all ephemeral room state (chat, hands, spotlight, flags). */
export async function wipeRoomState(room: string): Promise<void> {
  await roomRedis()
    .del(`chat:${room}`, `hands:${room}`, `g:spotlight:${room}`, `g:flags:${room}`)
    .catch(() => {});
}
