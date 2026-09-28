import { adminDb } from "./firebase-admin";
import { COL } from "./types";
import { kvSet, kvWrap } from "./kv";

/**
 * Adapter to the EXISTING student-portal collections (single source of truth,
 * read-only for this app):
 *   batches/{id}      { name, classCode, isActive, teacherId, studentCount, ... }
 *   users/{uid}       { email, name, role: "student"|"teacher", isActive }
 *   enrollments/{id}  { studentId (uid), batchId, studentName, status: "active"|"dropped" }
 *
 * The classroom keeps writing only to its own collections (Rooms, LiveSessions,
 * WaitingRoom, active_sessions, room_*). Batches and rosters are never written.
 */

export interface PortalBatch {
  batchId: string;
  name: string;
  classCode?: string;
  isActive?: boolean;
  studentCount?: number;
}

export async function isTeacher(uid: string): Promise<boolean> {
  if (!uid) return false;
  const doc = await adminDb().collection(COL.portalUsers).doc(uid).get();
  const role = doc.exists ? (doc.data() as { role?: string }).role : undefined;
  return role === "teacher";
}

export async function findUserByEmail(email: string) {
  return kvWrap(`user:${email.toLowerCase()}`, 60, async () => findUserByEmailDb(email));
}

async function findUserByEmailDb(email: string) {
  const snap = await adminDb()
    .collection(COL.portalUsers)
    .where("email", "==", email.toLowerCase())
    .limit(1)
    .get();
  return snap.empty ? null : snap.docs[0];
}

export async function hasActiveEnrollment(uid: string, batchId: string): Promise<boolean> {
  if (!uid || !batchId) return false;
  const snap = await adminDb()
    .collection(COL.portalEnrollments)
    .where("studentId", "==", uid)
    .where("batchId", "==", batchId)
    .where("status", "==", "active")
    .limit(1)
    .get();
  return !snap.empty;
}

/** Active portal batches, alphabetical. */
export async function activeBatches(): Promise<PortalBatch[]> {
  const snap = await adminDb()
    .collection(COL.portalBatches)
    .where("isActive", "==", true)
    .get();
  return snap.docs
    .map((d) => ({ batchId: d.id, ...(d.data() as Omit<PortalBatch, "batchId">) }))
    .sort((a, b) => (a.name || "").localeCompare(b.name || ""));
}

/**
 * The admin console snapshot: active batches + which rooms are live. This is
 * the ONE loader for /api/admin — Firestore is read only when the Redis copy
 * expires (the 30-minute server refresh keeps it warm), never per page load.
 */
export async function loadAdminSnapshot(): Promise<{
  batches: Array<PortalBatch & { currentRoom: string }>;
  liveRooms: unknown[];
}> {
  const [batches, rooms] = await Promise.all([
    activeBatches(),
    adminDb().collection(COL.rooms).where("isLive", "==", true).get(),
  ]);
  const liveByBatch = new Map<string, string>();
  rooms.docs.forEach((d) => {
    const r = d.data() as { batchId?: string; roomName?: string };
    if (r.batchId && r.roomName) liveByBatch.set(r.batchId, r.roomName);
  });
  return {
    batches: batches.map((b) => ({ ...b, currentRoom: liveByBatch.get(b.batchId) || "" })),
    liveRooms: rooms.docs.map((d) => d.data()),
  };
}

/**
 * Recompute the admin snapshot NOW and overwrite the cache. Called when a
 * class starts (room/create) and ends (end_class) so the "Start class /
 * Join class" button is correct the moment anyone opens the admin page —
 * not up to 30 minutes later when the TTL expires.
 */
export async function refreshAdminSnapshot(): Promise<void> {
  const snap = await loadAdminSnapshot();
  await kvSet("admin:snapshot", snap, 1800);
  console.log(`[admin] snapshot refreshed on class change (liveRooms=${snap.liveRooms.length})`);
}

/** One portal batch by id (for showing real names in the room header). */
export async function getBatchById(batchId: string): Promise<PortalBatch | null> {
  if (!batchId) return null;
  const doc = await adminDb().collection(COL.portalBatches).doc(batchId).get();
  if (!doc.exists) return null;
  return { batchId: doc.id, ...(doc.data() as Omit<PortalBatch, "batchId">) };
}

/** Roster = active enrollments joined with users (emails are only in users). */
export async function batchRoster(batchId: string) {
  const db = adminDb();
  const snap = await db
    .collection(COL.portalEnrollments)
    .where("batchId", "==", batchId)
    .where("status", "==", "active")
    .get();
  if (snap.empty) return [];
  const uids = snap.docs.map((d) => (d.data() as { studentId?: string }).studentId || "");
  const users = await db.getAll(...uids.filter(Boolean).map((uid) => db.collection(COL.portalUsers).doc(uid)));
  const emailByUid = new Map(
    users.map((u) => [u.id, (u.data() as { email?: string } | undefined)?.email || ""])
  );
  return snap.docs.map((d) => {
    const e = d.data() as { studentId?: string; studentName?: string };
    return {
      id: d.id,
      uid: e.studentId || "",
      email: emailByUid.get(e.studentId || "") || "",
      name: e.studentName || "",
    };
  });
}

/**
 * The batch's live room, derived from the app's own Rooms registry —
 * nothing is ever written back into portal batch docs.
 */
export async function currentRoomForBatch(batchId: string): Promise<string> {
  return kvWrap(`batchroom:${batchId}`, 15, () => currentRoomForBatchDb(batchId));
}

async function currentRoomForBatchDb(batchId: string): Promise<string> {
  if (!batchId) return "";
  const snap = await adminDb()
    .collection(COL.rooms)
    .where("batchId", "==", batchId)
    .where("isLive", "==", true)
    .get();
  let best: { roomName: string; createdAt: number } | null = null;
  snap.forEach((d) => {
    const r = d.data() as { roomName: string; createdAt?: number };
    if (!best || (r.createdAt || 0) > best.createdAt) best = { roomName: r.roomName, createdAt: r.createdAt || 0 };
  });
  return best ? (best as { roomName: string }).roomName : "";
}
