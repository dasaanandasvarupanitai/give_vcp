/**
 * Firestore data model — collections and document shapes.
 * All client writes are DENIED by firestore.rules; the Next.js backend
 * (Admin SDK) is the only writer.
 */

export const COL = {
  portalBatches: "batches", // PORTAL collection (read-only here): { name, classCode, isActive, teacherId, ... }
  portalUsers: "users", // PORTAL (read-only here): doc id = auth uid → { email, role: "student"|"teacher" }
  portalEnrollments: "enrollments", // PORTAL (read-only here): { studentId (uid), batchId, studentName, status }
  hosts: "Hosts_Admins", // legacy fallback host list: { email, name, canAdmin: true }
  liveSessions: "LiveSessions", // per (room, identity): join/leave/camera/rejoin tracking
  activeSessions: "active_sessions", // doc id = email: one-device limit { room, lastSeen }
  waitingRoom: "WaitingRoom", // { type: guest|student, email, name, batchId, room, reason, status, token? }
  rooms: "Rooms", // per room: { roomName, batchId, hostEmail, isLive, pinned_speakers, subhosts, recording }
  commands: "room_commands", // { room, type, target?, payload, createdAt, status } — host -> student prompts
  messages: "room_messages", // { room, identity, name, text, createdAt }
  hands: "room_hands", // doc id `${room}__${identity}`: { room, identity, name, raisedAt }
} as const;

export interface LiveSessionDoc {
  room: string;
  batchId: string;
  identity: string; // lowercase email or guest id
  name: string;
  role: string;
  first_join_time?: number; // epoch ms
  join_time?: number; // last (re)join
  leave_time?: number | null;
  rejoin_count: number;
  camera_on_ms: number;
  camera_off_ms: number;
  camera_off_start?: number | null;
  active_session: boolean;
  kicked_for_camera?: boolean;
  camera_violations?: number;
}

export interface WaitingRoomDoc {
  type: "guest" | "student";
  email?: string;
  guestId?: string;
  name: string;
  batchId: string;
  room: string;
  reason: string; // "not_in_batch" | "camera_off" | "manual"
  status: "waiting" | "admitted" | "denied";
  requestedAt: number;
  // written by backend at admit time; handed to the guest via status poll
  token?: string;
  role?: string;
}

export interface ChatMsg {
  id: string;
  from: string;
  name: string;
  text: string;
  /** "*" = everyone, else recipient identity (private) */
  to: string;
  at: number;
}

export interface RoomDoc {
  roomName: string;
  batchId: string;
  hostEmail: string;
  isLive: boolean;
  createdAt: number;
  endedAt?: number; // stamped at end_class — class length = endedAt - createdAt
  pinned_speakers: string[]; // max 2 identities, forced spotlight on every student UI
  subhosts: string[]; // identities promoted to sub-host
  guests: string[]; // identities marked guest — exempt from the camera rule
  shareOk: string[]; // identities individually allowed to share screen
  unmuteOk?: string[]; // identities individually granted mic publish via Ask to unmute
  // Host-tools flags (server-enforced; changing them reissues student tokens)
  autoMute?: boolean; // new joiners start muted
  allowUnmute?: boolean; // students may unmute themselves (default true)
  allowShare?: boolean; // students may share screen (default false; host/co-hosts always can)
  recording?: { active: boolean; egressId?: string; startedAt?: number; file?: string };
  // RTMP push to YouTube/Facebook. The stream key is NEVER stored — only the egress id.
  liveStream?: { active?: boolean; egressId?: string; platform?: string; startedAt?: number };
}

export interface CommandDoc {
  room: string;
  type:
    | "request_unmute"
    | "request_camera"
    | "promote_subhost"
    | "refresh_token"
    | "move_breakout"
    | "spotlight"
    | "end_class"
    | "info";
  target?: string; // identity, or "*" for everyone
  payload?: Record<string, unknown>;
  createdAt: number;
}

export interface MessageDoc {
  room: string;
  identity: string;
  name: string;
  text: string;
  /** "*" = everyone (default). Otherwise the recipient's identity (private chat). */
  to?: string;
  createdAt: number;
}

export const FIVE_MIN_MS = 5 * 60 * 1000;

/** room name helpers */
export const breakoutRoom = (room: string, n: number) => `${room}__breakout_${n}`;
