/**
 * In-process waiting-room change emitter. The SSE stream route registers
 * listeners; request/kick routes call notifyWaitingRoomChange() so the host's
 * panel updates instantly without polling Firestore.
 */
type Listener = (payload: string) => void;

const g = globalThis as unknown as { __wrListeners?: Set<Listener> };
if (!g.__wrListeners) g.__wrListeners = new Set();
const listeners = g.__wrListeners;

export function onWaitingRoomChange(listener: Listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function notifyWaitingRoomChange(room: string) {
  const payload = JSON.stringify({ room });
  listeners.forEach((l) => l(payload));
}
