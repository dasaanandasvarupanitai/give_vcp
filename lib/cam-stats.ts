import { roomRedis } from "./room-state";

/**
 * Per-class camera accounting, Redis hash `camstats:<room>` (3-day TTL).
 * The proctor cron calls camTick() once per minute per STUDENT with the
 * camera state read straight from the LiveKit server — the only truth
 * source, since LiveKit 1.13.7 never emits track_muted webhooks. Reported
 * accuracy is therefore ±1 minute and the reports page says so.
 *
 * Gap rule: ticks more than GAP_MS apart (app restart, or the student was
 * out of the class) count NOTHING either way — we never fabricate on-time
 * for minutes nobody observed.
 */
export interface CamStat {
  onMs: number;
  offMs: number;
  offs: number; // times the student turned the camera off (joined-off counts as 1)
  kicks: number; // removed by the 5-minute camera rule
  firstSeen: number;
  lastSeen: number;
  lastCam: "on" | "off";
  lastTs: number;
  kickedAt?: number; // currently kicked-out since (unset = not kicked)
  kickedMs?: number; // total time spent kicked out of this class
}

const GAP_MS = 5 * 60 * 1000; // cron ticks are 60s — anything past this is unobserved
const TTL_SECONDS = 3 * 24 * 60 * 60;
const key = (room: string) => `camstats:${room}`;

const fresh = (camOn: boolean, now: number): CamStat => ({
  onMs: 0,
  offMs: 0,
  offs: camOn ? 0 : 1, // joining with the camera off is one off-state
  kicks: 0,
  firstSeen: now,
  lastSeen: now,
  lastCam: camOn ? "on" : "off",
  lastTs: now,
});

export async function camTick(room: string, identity: string, camOn: boolean, now = Date.now()): Promise<void> {
  const r = roomRedis();
  const raw = await r.hget(key(room), identity).catch(() => null);
  let st: CamStat | null = null;
  if (raw) {
    try {
      st = JSON.parse(raw) as CamStat;
    } catch {
      st = null;
    }
  }
  if (!st) {
    st = fresh(camOn, now);
  } else {
    const dt = now - st.lastTs;
    if (dt > 0 && dt <= GAP_MS) {
      if (st.lastCam === "on") st.onMs += dt;
      else st.offMs += dt;
    }
    if (st.lastCam === "on" && !camOn) st.offs += 1;
    st.lastCam = camOn ? "on" : "off";
    st.lastTs = now;
    st.lastSeen = now;
  }
  await r
    .multi()
    .hset(key(room), identity, JSON.stringify(st))
    .expire(key(room), TTL_SECONDS)
    .exec()
    .catch(() => {});
}

export async function camKick(room: string, identity: string): Promise<void> {
  const r = roomRedis();
  const now = Date.now();
  const raw = await r.hget(key(room), identity).catch(() => null);
  let st: CamStat | null = null;
  if (raw) {
    try {
      st = JSON.parse(raw) as CamStat;
    } catch {
      st = null;
    }
  }
  if (!st) st = fresh(false, now); // kick without a prior tick (race) — still record it
  st.kicks += 1;
  st.kickedAt = now; // kicked-out clock starts; settleKick() stops it on return
  st.lastSeen = now;
  await r
    .multi()
    .hset(key(room), identity, JSON.stringify(st))
    .expire(key(room), TTL_SECONDS)
    .exec()
    .catch(() => {});
}

/** One student's stat row (or null). */
export async function getCamStat(room: string, identity: string): Promise<CamStat | null> {
  const raw = await roomRedis()
    .hget(key(room), identity)
    .catch(() => null);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as CamStat;
  } catch {
    return null;
  }
}

/**
 * The student is back (camera on, or class ended) — close the kicked-out
 * clock. No-op when they were not kicked.
 */
export async function settleKick(room: string, identity: string, now = Date.now()): Promise<void> {
  const st = await getCamStat(room, identity);
  if (!st?.kickedAt) return;
  st.kickedMs = (st.kickedMs || 0) + Math.max(0, now - st.kickedAt);
  st.kickedAt = 0;
  const r = roomRedis();
  await r
    .multi()
    .hset(key(room), identity, JSON.stringify(st))
    .expire(key(room), TTL_SECONDS)
    .exec()
    .catch(() => {});
}

export async function readCamStats(room: string): Promise<Record<string, CamStat>> {
  const r = roomRedis();
  const all = await r.hgetall(key(room)).catch(() => ({}) as Record<string, string>);
  const out: Record<string, CamStat> = {};
  for (const [identity, raw] of Object.entries(all)) {
    try {
      out[identity] = JSON.parse(raw) as CamStat;
    } catch {
      /* skip corrupt rows */
    }
  }
  return out;
}

/** End-of-class: read everything and wipe the hash. */
export async function drainCamStats(room: string): Promise<Record<string, CamStat>> {
  const stats = await readCamStats(room);
  if (Object.keys(stats).length) {
    await roomRedis().del(key(room)).catch(() => {});
  }
  return stats;
}

/** Wipe the hash — call only after the archive write succeeded. */
export async function wipeCamStats(room: string): Promise<void> {
  await roomRedis().del(key(room)).catch(() => {});
}
