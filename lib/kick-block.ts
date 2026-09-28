import { roomRedis } from "./room-state";

/**
 * Kick denylist — the second line of defense against rejoining with a held
 * LiveKit JWT. The webhook bounce is event-driven and can be missed (app
 * down at the wrong moment); this list is read by the 1-minute proctor cron,
 * which ejects listed identities no matter how they got in.
 *
 * Added at every kick (host kick + camera cron). Cleared the moment the host
 * admits the person or the camera auto-readmit fires. TTL = token lifetime.
 */
const TTL_SECONDS = 4 * 60 * 60;
const key = (room: string, identity: string) => `kickblock:${room}:${identity}`;

export async function addKickBlock(room: string, identity: string): Promise<void> {
  if (!room || !identity) return;
  await roomRedis().set(key(room, identity), "1", "EX", TTL_SECONDS).catch(() => {});
}

export async function clearKickBlock(room: string, identity: string): Promise<void> {
  if (!room || !identity) return;
  await roomRedis().del(key(room, identity)).catch(() => {});
}

export async function isKickBlocked(room: string, identity: string): Promise<boolean> {
  if (!room || !identity) return false;
  try {
    return (await roomRedis().get(key(room, identity))) === "1";
  } catch {
    return false; // Redis down — never mass-eject on a probe failure
  }
}
