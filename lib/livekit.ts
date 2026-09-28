import { AccessToken, DataPacket_Kind, EgressClient, RoomServiceClient, TrackSource, WebhookReceiver } from "livekit-server-sdk";

/**
 * Server-side LiveKit helpers.
 * - LIVEKIT_HOST: server-to-server URL (inside docker: http://livekit:7880)
 * - NEXT_PUBLIC_LIVEKIT_URL: the wss:// URL handed to browsers
 */

export function roomService(): RoomServiceClient {
  const host = process.env.LIVEKIT_HOST || "http://localhost:7880";
  return new RoomServiceClient(host, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);
}

/** Broadcast a JSON control message to everyone (or specific identities) in a
 * room. Failures are swallowed — clients recover via token state on rejoin. */
export async function sendToRoom(room: string, payload: unknown, destinations?: string[]) {
  const data = new TextEncoder().encode(JSON.stringify(payload));
  await roomService()
    .sendData(room, data, DataPacket_Kind.RELIABLE, { destinationIdentities: destinations })
    .catch(() => {});
}

export function egressClient(): EgressClient {
  const host = process.env.LIVEKIT_HOST || "http://localhost:7880";
  return new EgressClient(host, process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET);
}

export function webhookReceiver(): WebhookReceiver {
  return new WebhookReceiver(process.env.LIVEKIT_API_KEY!, process.env.LIVEKIT_API_SECRET!);
}

export type JoinRole = "host" | "subhost" | "guest" | "student" | "listener";

export interface TokenRequest {
  identity: string; // stable = lowercase email, or guest id
  name: string;
  room: string;
  role: JoinRole;
  metadata?: Record<string, unknown>;
  ttlMinutes?: number;
  /** Screen-share permission (students/guests need it; staff always have it). */
  canShare?: boolean;
  /** Unmute-themselves permission (host tools). false removes the mic source. */
  canUnmute?: boolean;
}

export async function createToken(req: TokenRequest): Promise<string> {
  const at = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, {
    identity: req.identity,
    name: req.name,
    ttl: (req.ttlMinutes ?? 4 * 60) * 60, // 4h — class length; a leaked token dies with the class
    metadata: JSON.stringify(req.metadata ?? {}),
  });
  const isStaff = req.role === "host" || req.role === "subhost";
  const isListener = req.role === "listener";
  // Publish sources are granted per role + host policy. Screen share is a
  // separate source — the LiveKit server itself rejects publishes beyond
  // these, so the permission is enforced by the media server, not the UI.
  const sources: TrackSource[] = isListener
    ? []
    : [
        TrackSource.CAMERA,
        ...(req.canUnmute === false ? [] : [TrackSource.MICROPHONE]),
        ...(req.canShare || isStaff ? [TrackSource.SCREEN_SHARE] : []),
      ];
  at.addGrant({
    room: req.room,
    roomJoin: true,
    canPublish: !isListener,
    canSubscribe: true,
    canPublishData: true,
    canPublishSources: sources.length ? sources : undefined,
    hidden: false,
    // Hosts get room admin (force mute, remove participants, close room).
    roomAdmin: isStaff,
    canUpdateOwnMetadata: true,
  });
  return await at.toJwt();
}
