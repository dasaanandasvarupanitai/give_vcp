import type { WaitingRoomDoc } from "./types";

/**
 * ONE waiting card per person. Duplicate knocks can stack several WaitingRoom
 * tickets for the same identity; the host must only ever see (and admit) the
 * newest one per identity. Shared by the manage:list action and the SSE
 * stream so both feeds always agree.
 */
export type WaitingTicket = { id: string } & WaitingRoomDoc;

export function dedupeNewestPerIdentity(items: WaitingTicket[]): WaitingTicket[] {
  const seen = new Set<string>();
  return items
    .slice()
    .sort((a, b) => (b.requestedAt || 0) - (a.requestedAt || 0))
    .filter((i) => {
      const k = i.email || i.guestId || i.id;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}
