"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  LiveKitRoom,
  useLocalParticipant,
  useParticipants,
  useTracks,
  type TrackReferenceOrPlaceholder,
} from "@livekit/components-react";
import { Room, RoomEvent, Track } from "livekit-client";
import type { LocalParticipant } from "livekit-client";
import { BackgroundProcessor } from "@/lib/background";
import type { ChatMsg } from "@/lib/types";
import "@livekit/components-styles";
import ParticipantTile from "./ParticipantTile";
import ChatPanel from "./ChatPanel";
import StreamControls from "./StreamControls";
import HostPanel from "./HostPanel";
import WaitingView from "./WaitingView";
import type { WaitingItem } from "./HostPanel";
import { api, idToken, useFirebaseUser } from "@/lib/client-auth";
import {
  IconAudioBars,
  IconCamera,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconCopy,
  IconHand,
  IconInfo,
  IconLeave,
  IconMaximize,
  IconMessage,
  IconMic,
  IconMicOff,
  IconMoreHorizontal,
  IconPin,
  IconRecord,
  IconScreenShare,
  IconShield,
  IconShieldCheck,
  IconSmile,
  IconStar,
  IconStop,
  IconUsers,
  IconVideo,
  IconVideoOff,
} from "./Icons";

export interface RoomAuth {
  token: string;
  url: string;
  role: "host" | "subhost" | "guest" | "student" | "listener";
  identity: string;
  batchName?: string;
  classCode?: string;
  canShare?: boolean;
  startMuted?: boolean;
  hostEmail?: string;
  subhosts?: string[];
  guests?: string[];
  shareOk?: string[];
  spotlight?: string[];
  recordingActive?: boolean;
  flags?: { autoMute?: boolean; allowUnmute?: boolean; allowShare?: boolean };
}

interface PendingRequest {
  promptId: string;
  type: "request_unmute" | "request_camera";
}

export type ChannelMsg =
  | { t: "chat"; id: string; from: string; name: string; text: string; to: string; at: number }
  | { t: "hand"; identity: string; raised: boolean }
  | { t: "react"; emoji: string; from: string; name?: string }
  | { t: "prompt"; promptId: string; type: "request_unmute" | "request_camera"; from: string; name: string; target: string }
  | { t: "ack"; promptId: string; accepted: boolean; from: string }
  | { t: "spotlight"; targets: string[] }
  | { t: "recording"; active: boolean; detail?: string }
  | { t: "streaming"; active: boolean; platform?: string }
  | {
      t: "state";
      hostEmail?: string;
      subhosts?: string[];
      guests?: string[];
      shareOk?: string[];
      spotlight?: string[];
      recording?: boolean;
      streaming?: boolean;
      flags?: { autoMute?: boolean; allowUnmute?: boolean; allowShare?: boolean };
    }
  | { t: "refresh"; skipStaff?: boolean }
  | { t: "promote" }
  | { t: "breakout"; room: string; batchId: string }
  | { t: "end" }
  | { t: "camera_kick"; reqId: string; room?: string }
  | { t: "sync-req"; from: string }
  | {
      t: "sync-resp";
      to: string;
      chat: ChatMsg[];
      hands: string[];
      spotlight: string[];
      flags: { autoMute?: boolean; allowUnmute?: boolean; allowShare?: boolean };
    };

export default function VideoRoom({ auth, room, batchId }: { auth: RoomAuth; room: string; batchId: string }) {
  // One Room instance per page visit (hook must live INSIDE the component).
  const roomObj = useMemo(() => new Room({ adaptiveStream: true, dynacast: true }), []);
  const [token, setToken] = useState(auth.token);
  const [classEnded, setClassEnded] = useState(false);
  // Camera rule kicked this participant — show the waiting room instead of
  // dumping them to the home page; host readmission re-enters them.
  const [cameraKicked, setCameraKicked] = useState<{ reqId: string } | null>(null);
  const cameraKickedRef = useRef(cameraKicked);
  cameraKickedRef.current = cameraKicked;
  // Remembered so the home screen can send the student back to their batch.
  useEffect(() => {
    try {
      sessionStorage.setItem("pc_last_batch", batchId || "");
      sessionStorage.setItem("pc_last_role", auth.role);
    } catch {}
  }, [batchId, auth.role]);

  // Promote to co-host swaps the token without leaving the page.
  // The refreshed fields (startMuted, canShare, role) MUST update the auth
  // state too — a promoted co-host inheriting their student-era startMuted
  // stayed mic-off forever.
  const [authRefresh, setAuthRefresh] = useState<Partial<RoomAuth>>({});
  const applyTokenResponse = useCallback(
    (d: Partial<RoomAuth>) => {
      setToken(d.token as string);
      setAuthRefresh((r) => ({ ...r, ...d }));
    },
    []
  );
  const rejoinWithNewToken = useCallback(async () => {
    const res = await api("/api/token", { body: { room, batchId } });
    if (res.ok) applyTokenResponse(res.data);
  }, [room, batchId, applyTokenResponse]);
  const authEffective = useMemo(() => ({ ...auth, ...authRefresh }), [auth, authRefresh]);

  // Connection lost (refresh race, network blip): a class member must land
  // BACK IN THE CLASS, never on another page. The room page's server gates
  // re-admit on reload — so auto-reload a few times, then ask for a click.
  const [connLost, setConnLost] = useState<{ tries: number } | null>(null);
  const classEndedRef = useRef(classEnded);
  classEndedRef.current = classEnded;

  useEffect(() => {
    if (classEnded && auth.role === "host") {
      window.location.replace("/admin");
    }
  }, [classEnded, auth.role]);

  if (classEnded) {
    // Everyone except the host gets the simple farewell — no links, no login.
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-3 px-4 text-center">
        <h1 className="text-xl font-bold">Hare Krishna! All glories to Srila Prabhupada!</h1>
        <p className="text-slate-600">Thank You for joining the class.</p>
      </div>
    );
  }

  if (cameraKicked) {
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4 px-4 text-center">
        <div className="card w-full space-y-3">
          <h1 className="text-xl font-bold">You were moved to the waiting room</h1>
          <p className="text-sm text-slate-500">
            Your camera stayed off for more than 5 minutes. Turn your camera on — the host can let
            you back in.
          </p>
          {cameraKicked.reqId ? (
            <WaitingView reqId={cameraKicked.reqId} room={room} forceArmer />
          ) : (
            <p className="text-sm text-slate-400">Waiting for the host…</p>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      <LiveKitRoom
        key={token}
        room={roomObj}
        token={token}
        serverUrl={auth.url || process.env.NEXT_PUBLIC_LIVEKIT_URL}
        connectOptions={{ autoSubscribe: true }}
        audio={authEffective.role !== "listener" && !authEffective.startMuted}
        video={authEffective.role !== "listener" && authEffective.role !== "guest"}
        onConnected={() => {
          // Back in the class — clear the rejoin loop-guard + left flag.
          try {
            sessionStorage.removeItem("pc_rejoin_tries");
            sessionStorage.removeItem("pc_left_intentional");
          } catch {}
          setConnLost(null);
        }}
      onDisconnected={() => {
        // A camera-rule kick keeps the student on the waiting screen — the
        // disconnect is expected, do not bounce them to the home page.
        if (classEndedRef.current || cameraKickedRef.current) return;
        // Intentional leave/end navigates away — never "rejoin" that.
        try {
          if (sessionStorage.getItem("pc_left_intentional")) {
            sessionStorage.removeItem("pc_left_intentional");
            return;
          }
        } catch {}
        // A class member must land back IN THE CLASS, never on another page:
        // auto-reload (the room page's server gates re-admit) with a
        // loop-guard so a dead connection can't reload forever.
        setConnLost(null);
        let tries = 0;
        try {
          tries = Number(sessionStorage.getItem("pc_rejoin_tries") || "0") + 1;
          sessionStorage.setItem("pc_rejoin_tries", String(tries));
        } catch {}
        setConnLost({ tries });
        if (tries <= 3) {
          setTimeout(() => window.location.reload(), 1200);
        }
      }}
      onError={(err) => console.error("[room] connection error", err)}
      className="h-screen w-screen"
      data-lk-theme="default"
    >
      <RoomContent
        room={room}
        roomObj={roomObj}
        batchId={batchId}
        auth={authEffective}
        onToken={setToken}
        onPromoted={rejoinWithNewToken}
        onClassEnded={() => setClassEnded(true)}
        onBreakout={async (breakoutRoom: string) => {
          // Session cookie for the breakout room was created server-side.
          window.location.href = `/room/${encodeURIComponent(breakoutRoom)}?batch=${encodeURIComponent(
            batchId
          )}&authtoken=1`;
        }}
        onCameraKicked={(reqId: string) => {
          // Readmission resets AV to entry defaults (mic OFF for everyone) —
          // clear the saved mic/camera state so the restore can't bring the
          // old mic state back.
          try {
            sessionStorage.removeItem(`pc_av_${room}`);
          } catch {}
          setCameraKicked({ reqId });
        }}
      />
      </LiveKitRoom>
      {connLost && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-white/95 px-6 text-center">
          <img src="/logo.png" alt="Gauravani Institute" className="h-14 w-14 rounded-full shadow ring-4 ring-orange-100" />
          <p className="text-base font-semibold text-slate-900">Connection lost</p>
          <p className="text-sm text-slate-500">
            {connLost.tries <= 3 ? "Rejoining the class…" : ""}
          </p>
          {connLost.tries > 3 && (
            <button className="btn-primary mt-2 px-5 py-2" onClick={() => window.location.reload()}>
              Rejoin class
            </button>
          )}
        </div>
      )}
    </>
  );
}

function RoomContent({
  room,
  roomObj,
  batchId,
  auth,
  onToken,
  onPromoted,
  onClassEnded,
  onBreakout,
  onCameraKicked,
}: {
  room: string;
  roomObj: Room;
  batchId: string;
  auth: RoomAuth;
  onToken: (t: string) => void;
  onPromoted: () => void;
  onClassEnded: () => void;
  onBreakout: (breakoutRoom: string, breakoutToken: string) => void;
  onCameraKicked: (reqId: string) => void;
}) {
  const isStaff = auth.role === "host" || auth.role === "subhost";
  const isListener = auth.role === "listener";
  const isGuest = auth.role === "guest";
  const { localParticipant } = useLocalParticipant();
  const participants = useParticipants();
  const { user } = useFirebaseUser();

  // AV state restore: refreshing the page must bring back the mic/camera the
  // person had. sessionStorage per tab (just toggle booleans — no tokens).
  // Readmission (camera/host kick) CLEARS it: every entry is muted again.
  const avKey = `pc_av_${room}`;
  const loadAv = (): { mic?: boolean; cam?: boolean } => {
    try {
      return JSON.parse(sessionStorage.getItem(avKey) || "{}");
    } catch {
      return {};
    }
  };
  const saveAv = (patch: { mic?: boolean; cam?: boolean }) => {
    try {
      sessionStorage.setItem(avKey, JSON.stringify({ ...loadAv(), ...patch }));
    } catch {}
  };
  const savedAv = loadAv();
  const [micOn, setMicOn] = useState(
    () =>
      savedAv.mic !== undefined
        ? savedAv.mic && (isStaff || auth.flags?.allowUnmute !== false)
        : !isListener && !auth.startMuted
  );
  // Guests are listeners: no camera by default (and no attendance/kick rules).
  const [camOn, setCamOn] = useState(
    () => (savedAv.cam !== undefined ? savedAv.cam : !isListener && !isGuest)
  );
  const [handUp, setHandUp] = useState(false);
  const [tab, setTab] = useState<"none" | "participants" | "chat" | "waiting">("none");
  const [view, setView] = useState<"gallery" | "speaker">("gallery");
  // Bandwidth guard: downloading every camera in a 50-person gallery burns
  // server bandwidth fast. Until the user picks a view themselves, big classes
  // default to speaker view (1 big stream + audio instead of 50 small ones).
  const [viewManual, setViewManual] = useState(false);
  useEffect(() => {
    if (!viewManual) setView(participants.length > 12 ? "speaker" : "gallery");
  }, [participants.length, viewManual]);
  const [leaveMenu, setLeaveMenu] = useState(false);
  const [hostMenu, setHostMenu] = useState(false);
  const [bgMenu, setBgMenu] = useState(false);
  const [bgUrl, setBgUrl] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [recBusy, setRecBusy] = useState<null | "starting" | "stopping">(null);
  const [bgMode, setBgMode] = useState<"off" | "blur" | "image">("off");
  const [bgAvailable, setBgAvailable] = useState(false);
  const [pending, setPending] = useState<PendingRequest[]>([]);
  const [banner, setBanner] = useState("");
  const [waitingItems, setWaitingItems] = useState<WaitingItem[]>([]);
  const [localPins, setLocalPins] = useState<string[]>([]);

  // Zoom layout state
  const [infoOpen, setInfoOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [reactOpen, setReactOpen] = useState(false);
  const [reactions, setReactions] = useState<Array<{ id: string; emoji: string; name: string }>>([]);
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const filmstripRef = useRef<HTMLDivElement>(null);

  const scrollFilmstrip = (dir: "left" | "right") => {
    if (filmstripRef.current) {
      filmstripRef.current.scrollBy({ left: dir === "left" ? -240 : 240, behavior: "smooth" });
    }
  };

  const triggerReaction = (emoji: string) => {
    setReactOpen(false);
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const senderName = user?.displayName || user?.email || auth.identity;
    send({ t: "react", emoji, from: auth.identity, name: senderName });
    setReactions((prev) => [...prev, { id, emoji, name: senderName }]);
    setTimeout(() => {
      setReactions((prev) => prev.filter((r) => r.id !== id));
    }, 3000);
  };

  // Live room state — init from the token snapshot, then updated purely over
  // the data channel. ZERO Firestore reads during the class.
  const [hostEmail, setHostEmail] = useState(auth.hostEmail || "");
  const [subhosts, setSubhosts] = useState<string[]>(auth.subhosts || []);
  const [guests, setGuests] = useState<string[]>(auth.guests || []);
  const [shareOk, setShareOk] = useState<string[]>(auth.shareOk || []);
  const [spotlighted, setSpotlighted] = useState<string[]>(auth.spotlight || []);
  const [recordingActive, setRecordingActive] = useState(auth.recordingActive || false);
  const [streamingActive, setStreamingActive] = useState(false);
  const [flags, setFlags] = useState<{
    autoMute?: boolean;
    allowUnmute?: boolean;
    allowShare?: boolean;
  }>(auth.flags || {});
  const [hands, setHands] = useState<Record<string, boolean>>({});
  const [chat, setChat] = useState<ChatMsg[]>([]);
  // Unread notification dots per conversation ("*" = Everyone, else identity).
  // Owned HERE (not ChatPanel) so counts survive the panel being closed.
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [activeConv, setActiveConv] = useState<string | null>(null);
  const setFlag = (name: "autoMute" | "allowUnmute" | "allowShare", value: boolean) => {
    setFlags((f) => ({ ...f, [name]: value }));
    api("/api/controls", { body: { action: "set_flags", room, payload: { [name]: value } } });
  };

  const staffIds = useMemo(
    () => [...new Set([hostEmail, ...subhosts].filter(Boolean))],
    [hostEmail, subhosts]
  );

  const tracks = useTracks([Track.Source.Camera], { updateOnlyOn: [] });
  const screens = useTracks([Track.Source.ScreenShare], { updateOnlyOn: [] });

  // ---------- data channel ----------
  const chatRef = useRef<ChatMsg[]>([]);
  const handsRef = useRef<Record<string, boolean>>({});
  const spotlightRef = useRef<string[]>(auth.spotlight || []);
  const flagsRef = useRef(auth.flags || {});
  const tabRef = useRef(tab);
  const activeConvRef = useRef(activeConv);
  chatRef.current = chat;
  handsRef.current = hands;
  spotlightRef.current = spotlighted;
  flagsRef.current = flags;
  tabRef.current = tab;
  activeConvRef.current = activeConv;

  const send = useCallback(
    (msg: ChannelMsg, destinations?: string[]) => {
      const lp = localParticipant as LocalParticipant | undefined;
      if (!lp) return;
      try {
        lp.publishData(new TextEncoder().encode(JSON.stringify(msg)), {
          reliable: true,
          destinationIdentities: destinations,
        });
      } catch (err) {
        console.error("[channel] send failed", err);
      }
    },
    [localParticipant]
  );

  // Server-authoritative join snapshot: chat log, hands, spotlight, flags all
  // come from the app server (Redis-backed) — no client-to-client sync and no
  // host-browser keeper. If the host's browser dies, nothing is lost.
  useEffect(() => {
    if (!roomObj || !user) return;
    let cancelled = false;
    (async () => {
      const res = await api(`/api/room/state?room=${encodeURIComponent(room)}`, { method: "GET" });
      if (cancelled || !res.ok || !res.data) {
        if (!cancelled && !res.ok) console.warn("[room] state fetch failed", res.status, res.data);
        return;
      }
      const d = res.data as {
        chat?: ChatMsg[];
        hands?: Record<string, boolean>;
        spotlight?: string[];
        flags?: { autoMute?: boolean; allowUnmute?: boolean; allowShare?: boolean };
        recording?: boolean;
        streaming?: boolean;
      };
      if (Array.isArray(d.chat) && d.chat.length) setChat((c) => (c.length ? c : d.chat as ChatMsg[]));
      if (d.hands) {
        setHands((h) => ({ ...d.hands, ...h })); // local optimistic state wins
        if (auth.identity in d.hands) setHandUp(!!d.hands[auth.identity]);
      }
      if (d.spotlight && d.spotlight.length) setSpotlighted(d.spotlight);
      if (d.flags) setFlags((f) => ({ ...d.flags, ...f }));
      if (typeof d.recording === "boolean") setRecordingActive(d.recording);
      if (typeof d.streaming === "boolean") setStreamingActive(d.streaming);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roomObj, user]);

  useEffect(() => {
    if (!roomObj) return;
    const onBinaryOrText = async (payload: Uint8Array, participant: unknown, _kind: unknown, _topic: unknown) => {
      let msg: ChannelMsg;
      try {
        msg = JSON.parse(new TextDecoder().decode(payload)) as ChannelMsg;
      } catch {
        return;
      }
      const from = (participant as { identity?: string })?.identity || "";
      switch (msg.t) {
        case "chat": {
          if (msg.to !== "*" && msg.to !== auth.identity && msg.from !== auth.identity) return;
          // Conversation key: "*" for public; for private, the OTHER party.
          const key = !msg.to || msg.to === "*" ? "*" : msg.from === auth.identity ? msg.to : msg.from;
          const exists = chatRef.current.some((m) => m.id === msg.id);
          if (!exists) {
            setChat((c) => (c.some((m) => m.id === msg.id) ? c : [...c, msg].slice(-500)));
            const viewing = tabRef.current === "chat" && activeConvRef.current === key;
            if (!viewing) setUnread((u) => ({ ...u, [key]: (u[key] || 0) + 1 }));
          }
          break;
        }
        case "hand": {
          setHands((h) => ({ ...h, [msg.identity]: msg.raised }));
          break;
        }
        case "react": {
          const id = `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const emoji = msg.emoji || "👍";
          const senderName = msg.name || "";
          setReactions((prev) => [...prev, { id, emoji, name: senderName }]);
          setTimeout(() => {
            setReactions((prev) => prev.filter((r) => r.id !== id));
          }, 3000);
          break;
        }
        case "prompt": {
          const mine = msg.target === auth.identity || msg.target === "*";
          if (!mine || isListener) return;
          setPending((p) =>
            p.some((x) => x.promptId === msg.promptId) ? p : [...p, { promptId: msg.promptId, type: msg.type }]
          );
          break;
        }
        case "spotlight": {
          setSpotlighted(msg.targets);
          break;
        }
        case "recording": {
          setRecordingActive(msg.active);
          if (msg.detail) setBanner(msg.detail);
          break;
        }
        case "streaming": {
          setStreamingActive(msg.active);
          break;
        }
        case "state": {
          if (msg.hostEmail !== undefined) setHostEmail(msg.hostEmail);
          if (msg.subhosts) setSubhosts(msg.subhosts);
          if (msg.guests) setGuests(msg.guests);
          if (msg.shareOk) setShareOk(msg.shareOk);
          if (msg.spotlight) setSpotlighted(msg.spotlight);
          if (msg.recording !== undefined) setRecordingActive(msg.recording);
          if (msg.streaming !== undefined) setStreamingActive(msg.streaming);
          if (msg.flags) setFlags(msg.flags);
          break;
        }
        case "refresh": {
          if (msg.skipStaff && (auth.role === "host" || auth.role === "subhost")) return;
          await onPromoted();
          break;
        }
        case "promote": {
          setBanner("You are now a co-host 🎉");
          await onPromoted();
          break;
        }
        case "breakout": {
          onBreakout(msg.room, "");
          break;
        }
        case "end": {
          onClassEnded();
          break;
        }
        case "camera_kick": {
          // The camera rule removed us — show the waiting room, not the exit.
          // Release the camera device FIRST: Firefox refuses a second capture
          // while the class track is still open ("device busy").
          try {
            await localParticipant?.setCameraEnabled(false);
            const camPub = localParticipant?.getTrackPublication(Track.Source.Camera);
            (camPub?.track as unknown as { mediaStreamTrack?: MediaStreamTrack } | undefined)
              ?.mediaStreamTrack?.stop();
          } catch {
            /* best effort */
          }
          onCameraKicked(msg.reqId || "");
          break;
        }
        default:
          break;
      }
    };
    roomObj.on(RoomEvent.DataReceived, onBinaryOrText as never);
    return () => {
      roomObj.off(RoomEvent.DataReceived, onBinaryOrText as never);
    };
  }, [roomObj, auth.identity, auth.role, isListener, isStaff, send, onPromoted, onClassEnded, onBreakout, onCameraKicked]);

  // Heartbeat keeps the one-device flag fresh while connected.
  useEffect(() => {
    if (!user || isListener) return;
    const beat = () => api("/api/heartbeat", { body: { room } });
    beat();
    const iv = setInterval(beat, 30 * 1000);
    return () => clearInterval(iv);
  }, [room, user, isListener]);

  // Virtual background availability check (loads model lazily).
  const processorRef = useRef<BackgroundProcessor | null>(null);
  const rawTrackRef = useRef<MediaStreamTrack | null>(null);
  const processedPubRef = useRef<unknown>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);

  const ensureProcessor = useCallback(async () => {
    if (processorRef.current) return processorRef.current;
    const p = await BackgroundProcessor.create();
    setBgAvailable(!!p);
    processorRef.current = p;
    return p;
  }, []);

  const applyBackground = useCallback(
    async (mode: "off" | "blur" | "image", imageUrl?: string) => {
      const lp = localParticipant as LocalParticipant | undefined;
      if (!lp) return;
      setBgMode(mode);
      if (mode === "off") {
        processorRef.current?.stop();
        const processed = processedPubRef.current as any;
        if (processed) {
          try {
            await lp.unpublishTrack(processed, true);
          } catch {}
          processedPubRef.current = null;
        }
        const raw = rawTrackRef.current;
        if (raw) {
          try {
            await lp.publishTrack(raw, { source: Track.Source.Camera });
          } catch {}
        }
        return;
      }
      const processor = await ensureProcessor();
      if (!processor) {
        setBanner("Virtual background unavailable (model not loaded).");
        setBgMode("off");
        return;
      }
      if (mode === "image") {
        if (!imageUrl) return;
        const img = new Image();
        img.src = imageUrl;
        await img.decode().catch(() => {});
        processor.setMode("image", img);
        setBgUrl(imageUrl);
      } else {
        processor.setMode("blur");
        setBgUrl(null);
      }
      const pub = lp.getTrackPublication(Track.Source.Camera);
      const current = pub?.track as any;
      if (!current) return;
      if (!rawTrackRef.current) {
        rawTrackRef.current = (current.mediaStreamTrack || current) as MediaStreamTrack;
      }
      if (processedPubRef.current) return; // already replaced; just mode switch
      try {
        if (!videoElRef.current) {
          videoElRef.current = document.createElement("video");
          videoElRef.current.muted = true;
          videoElRef.current.playsInline = true;
        }
        const videoEl = videoElRef.current;
        videoEl.srcObject = new MediaStream([rawTrackRef.current]);
        await videoEl.play().catch(() => {});
        const canvas = processor.start(videoEl);
        const stream = canvas.captureStream(30);
        const canvasTrack = stream.getVideoTracks()[0];
        await lp.unpublishTrack(current as any, false);
        const newPub = await lp.publishTrack(canvasTrack, { source: Track.Source.Camera });
        processedPubRef.current = newPub.track;
      } catch (err) {
        console.error("[background] apply failed", err);
        setBanner("Could not apply virtual background.");
      }
    },
    [localParticipant, ensureProcessor]
  );

  useEffect(() => {
    return () => {
      processorRef.current?.stop();
    };
  }, []);

  const toggleMic = async () => {
    const lp = localParticipant;
    if (!lp) return;
    if (!micOn && !isStaff && flags.allowUnmute === false) {
      setBanner("The host has disabled unmuting.");
      return;
    }
    const next = !micOn;
    await lp.setMicrophoneEnabled(next);
    setMicOn(next);
    saveAv({ mic: next });
  };
  const toggleCam = async () => {
    const lp = localParticipant;
    if (!lp) return;
    const next = !camOn;
    await lp.setCameraEnabled(next);
    setCamOn(next);
    saveAv({ cam: next });
  };
  const toggleShare = async () => {
    const lp = localParticipant as LocalParticipant | undefined;
    if (!lp) return;
    try {
      const pub = lp.getTrackPublication(Track.Source.ScreenShare);
      if (pub) {
        await lp.unpublishTrack(pub.track as any);
        setSharing(false);
      } else {
        await lp.setScreenShareEnabled(true);
        setSharing(true);
      }
    } catch (err) {
      console.error("[share] failed", err);
      setBanner("Screen sharing was blocked.");
      setSharing(false);
    }
  };
  const toggleHand = async () => {
    const next = !handUp;
    setHandUp(next);
    // Optimistic self-view; the server validates, records, and broadcasts —
    // student-initiated hands no longer ride an unlogged client-to-client path.
    setHands((h) => ({ ...h, [auth.identity]: next }));
    const res = await api("/api/room/say", { body: { room, type: "hand", raised: next } });
    if (!res.ok) setBanner(res.data?.error === "not_in_room" ? "Rejoin the class to raise your hand." : "Could not send hand raise.");
  };

  // Opening the chat tab (or switching conversation) clears that dot.
  useEffect(() => {
    if (tab === "chat" && activeConv) setUnread((u) => (u[activeConv] ? { ...u, [activeConv]: 0 } : u));
  }, [tab, activeConv]);

  // Staff waiting-room feed: SSE push + 10s safety-net poll. Lives at this
  // level so the tab count/dot stays live even when the panel is closed.
  useEffect(() => {
    if (!isStaff) return;
    let stopped = false;
    let es: EventSource | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const loadList = async () => {
      const res = await api("/api/waiting-room/manage", { body: { action: "list", room } });
      if (!stopped && res.ok && Array.isArray(res.data?.items)) setWaitingItems(res.data.items);
    };
    const connect = async () => {
      if (stopped) return;
      const token = await idToken();
      if (stopped) return;
      if (!token) {
        retry = setTimeout(connect, 4000);
        return;
      }
      es = new EventSource(
        `/api/waiting-room/stream?room=${encodeURIComponent(room)}&token=${encodeURIComponent(token)}`
      );
      es.onmessage = (ev) => {
        try {
          const data = JSON.parse(ev.data);
          if (Array.isArray(data.items)) setWaitingItems(data.items);
        } catch {}
      };
      es.onerror = () => {
        es?.close();
        es = null;
        if (!stopped) retry = setTimeout(connect, 4000);
      };
    };
    connect();
    loadList();
    const poll = setInterval(loadList, 10_000);
    return () => {
      stopped = true;
      es?.close();
      if (retry) clearTimeout(retry);
      clearInterval(poll);
    };
  }, [isStaff, room]);

  // Optimistic admit/deny — the row vanishes instantly; on failure the
  // server's list is re-fetched AT ONCE so the card returns immediately
  // (never silently swallowed — a lost admit must be visible to retry).
  const handleWaitingAct = useCallback(
    async (action: "admit" | "deny", reqId: string) => {
      setWaitingItems((w) => w.filter((x) => x.id !== reqId));
      const res = await api("/api/waiting-room/manage", { body: { action, room, reqId } });
      if (!res.ok) {
        console.warn(`[waiting] ${action} failed (${res.status}) — refreshing list`);
        const list = await api("/api/waiting-room/manage", { body: { action: "list", room } });
        if (list.ok && Array.isArray(list.data?.items)) setWaitingItems(list.data.items);
      }
    },
    [room]
  );

  const handleActiveConv = useCallback((key: string | null) => {
    setActiveConv(key);
    if (key) setUnread((u) => (u[key] ? { ...u, [key]: 0 } : u));
  }, []);

  const mainIds = useMemo(
    () => [...new Set([...spotlighted, ...localPins])],
    [spotlighted, localPins]
  );
  const totalUnread = useMemo(() => Object.values(unread).reduce((a, b) => a + b, 0), [unread]);
  // Every participant gets a tile — camera off renders a black avatar tile
  // (Zoom behavior), it must not vanish from the stage.
  const allTiles = useMemo(() => {
    const withCam = new Set(tracks.map((t) => t.participant.identity));
    const without = participants
      .filter((p) => !withCam.has(p.identity))
      .map((p) => ({ participant: p, source: Track.Source.Camera }) as TrackReferenceOrPlaceholder);
    return [...tracks, ...without];
  }, [tracks, participants]);
  const mainTiles = allTiles.filter((t) => mainIds.includes(t.participant.identity));
  const gridTiles = allTiles.filter((t) => !mainIds.includes(t.participant.identity));
  const speakerTile = mainTiles[0] || gridTiles[0] || allTiles[0];

  // Gallery pagination — rendering 200 DOM video tiles at once crawls the
  // browser even with adaptiveStream. 16 tiles per page keeps decode + layout
  // cheap; paging is instant since all tracks stay subscribed.
  const GALLERY_PAGE_SIZE = 16;
  const [galleryPage, setGalleryPage] = useState(0);
  const galleryPages = Math.max(1, Math.ceil(gridTiles.length / GALLERY_PAGE_SIZE));
  const safeGalleryPage = Math.min(galleryPage, galleryPages - 1);
  const pagedTiles = gridTiles.slice(
    safeGalleryPage * GALLERY_PAGE_SIZE,
    safeGalleryPage * GALLERY_PAGE_SIZE + GALLERY_PAGE_SIZE
  );

  const toggleTab = (t: "participants" | "chat" | "waiting") =>
    setTab((cur) => (cur === t ? "none" : t));

  return (
    <div className="room-root flex flex-col bg-black text-white">
      {/* Zoom-style Dark Header */}
      <header className="zoom-header">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          {/* Zoom Info dropdown toggle */}
          <div className="relative">
            <button
              onClick={() => setInfoOpen((v) => !v)}
              className="flex h-7 w-7 items-center justify-center rounded-full hover:bg-zinc-800 text-zinc-300 hover:text-white transition"
              title="Meeting Information"
            >
              <IconInfo className="h-4 w-4" />
            </button>
            {infoOpen && (
              <div className="absolute left-0 top-9 z-50 w-72 rounded-xl border border-zinc-700 bg-zinc-900 p-3 shadow-2xl text-xs text-zinc-200">
                <div className="flex items-center justify-between pb-2 border-b border-zinc-800">
                  <span className="font-semibold text-white">Meeting Info</span>
                  <button onClick={() => setInfoOpen(false)} className="text-zinc-400 hover:text-white">✕</button>
                </div>
                <div className="space-y-2 mt-2">
                  <div>
                    <p className="text-zinc-400 text-[10px] uppercase font-bold">Topic</p>
                    <p className="font-medium text-white truncate">{auth.batchName || room}</p>
                  </div>
                  <div>
                    <p className="text-zinc-400 text-[10px] uppercase font-bold">Host</p>
                    <p className="text-zinc-300 truncate">{hostEmail || "Teacher"}</p>
                  </div>
                  <div>
                    <p className="text-zinc-400 text-[10px] uppercase font-bold">Meeting ID</p>
                    <p className="font-mono text-zinc-300">{room}</p>
                  </div>
                  <div className="pt-1">
                    <button
                      onClick={() => {
                        const link = `${window.location.origin}/join?room=${encodeURIComponent(room)}&batch=${encodeURIComponent(batchId)}`;
                        navigator.clipboard.writeText(link);
                        setCopiedLink(true);
                        setTimeout(() => setCopiedLink(false), 2000);
                      }}
                      className="w-full flex items-center justify-center gap-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 py-1.5 text-white transition font-medium"
                    >
                      <IconCopy className="h-3.5 w-3.5" />
                      {copiedLink ? "Link Copied!" : "Copy Invite Link"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Green Shield Icon matching Zoom */}
          <div className="flex items-center text-emerald-400" title="Enhanced End-to-End Encryption">
            <IconShieldCheck className="h-4 w-4" />
          </div>

          {/* Meeting Title */}
          <div className="min-w-0">
            <h1 className="truncate text-xs sm:text-sm font-semibold tracking-tight text-zinc-200">
              {auth.batchName ? `${auth.batchName}'s Meeting` : (hostEmail ? `${hostEmail.split("@")[0]}'s Zoom Meeting` : `${room} Meeting`)}
            </h1>
          </div>
        </div>

        {/* Center: Badges */}
        <div className="hidden sm:flex items-center gap-2">
          {recordingActive && (
            <span className="zoom-badge zoom-badge-red">
              <span className="h-2 w-2 rounded-full bg-red-500 animate-ping" />
              Recording
            </span>
          )}
          {streamingActive && (
            <span className="zoom-badge zoom-badge-red">
              <span className="h-2 w-2 rounded-full bg-red-500" />
              Live
            </span>
          )}
          {screens.length > 0 && (
            <span className="zoom-badge zoom-badge-active">
              Screen Shared
            </span>
          )}
          {banner && <span className="zoom-badge">{banner}</span>}
        </div>

        {/* Right side: View selector and Fullscreen */}
        <div className="flex items-center gap-1.5">
          <div className="flex items-center bg-zinc-900 border border-zinc-800 rounded-lg p-0.5">
            <button
              onClick={() => {
                setViewManual(true);
                setView("speaker");
              }}
              className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                view === "speaker" ? "bg-zinc-700 text-white shadow-sm" : "text-zinc-400 hover:text-white"
              }`}
            >
              Speaker
            </button>
            <button
              onClick={() => {
                setViewManual(true);
                setView("gallery");
              }}
              className={`rounded px-2.5 py-1 text-xs font-medium transition ${
                view === "gallery" ? "bg-zinc-700 text-white shadow-sm" : "text-zinc-400 hover:text-white"
              }`}
            >
              Gallery
            </button>
          </div>

          <button
            onClick={() => {
              if (document.fullscreenElement) document.exitFullscreen();
              else document.documentElement.requestFullscreen().catch(() => {});
            }}
            className="flex h-7 w-7 items-center justify-center rounded-lg hover:bg-zinc-800 text-zinc-400 hover:text-white transition"
            title="Toggle fullscreen"
          >
            <IconMaximize className="h-4 w-4" />
          </button>
        </div>
      </header>

      <div className="relative flex flex-1 overflow-hidden">
        {/* Zoom Main Stage */}
        <div className="zoom-stage">
          {/* Floating live reactions display */}
          {reactions.length > 0 && (
            <div className="pointer-events-none absolute bottom-12 left-6 z-40 flex flex-col gap-2">
              {reactions.map((r) => (
                <div key={r.id} className="flex items-center gap-2 rounded-full bg-black/80 border border-white/10 px-3 py-1.5 text-white backdrop-blur shadow-xl animate-bounce">
                  <span className="text-2xl">{r.emoji}</span>
                  {r.name && <span className="text-xs font-medium text-zinc-300">{r.name}</span>}
                </div>
              ))}
            </div>
          )}

          {screens.length > 0 ? (
            /* Screen Sharing Mode */
            <div className="flex-1 flex flex-col overflow-hidden">
              <div className="flex-1 relative flex items-center justify-center bg-black p-2 overflow-hidden">
                <ParticipantTile
                  key={screens[0].participant.identity + "-share"}
                  trackRef={screens[0]}
                  isLocal={screens[0].participant.identity === auth.identity}
                  handRaised={false}
                  isSpotlighted={false}
                  isLocallyPinned={false}
                  big
                  fill
                />
              </div>
              {/* Filmstrip under screen share */}
              <div className="zoom-filmstrip border-t border-zinc-900">
                <div ref={filmstripRef} className="zoom-filmstrip-scroll px-4 w-full">
                  {allTiles.map((t) => (
                    <div
                      key={t.participant.identity}
                      onClick={() => setLocalPins([t.participant.identity])}
                      className="cursor-pointer"
                    >
                      <ParticipantTile
                        trackRef={t}
                        thumbnail
                        isLocal={t.participant.identity === auth.identity}
                        handRaised={!!hands[t.participant.identity]}
                        isSpotlighted={spotlighted.includes(t.participant.identity)}
                        isLocallyPinned={localPins.includes(t.participant.identity)}
                        onLocalPin={() => setLocalPins([t.participant.identity])}
                        onUnpin={() => setLocalPins((p) => p.filter((x) => x !== t.participant.identity))}
                      />
                    </div>
                  ))}
                </div>
              </div>
            </div>
          ) : view === "speaker" ? (
            /* Speaker View with Top Filmstrip Carousel (Matching the user screenshot!) */
            <div className="flex-1 flex flex-col overflow-hidden">
              {allTiles.length > 1 && (
                <div className="zoom-filmstrip">
                  <button
                    onClick={() => scrollFilmstrip("left")}
                    className="absolute left-1 z-20 flex h-7 w-7 items-center justify-center rounded-full bg-black/80 text-white shadow hover:bg-zinc-800 transition"
                    title="Previous participants"
                  >
                    <IconChevronLeft className="h-4 w-4" />
                  </button>

                  <div ref={filmstripRef} className="zoom-filmstrip-scroll px-8 w-full">
                    {allTiles.map((t) => (
                      <div
                        key={t.participant.identity}
                        onClick={() => setLocalPins([t.participant.identity])}
                        className="cursor-pointer"
                      >
                        <ParticipantTile
                          trackRef={t}
                          thumbnail
                          isLocal={t.participant.identity === auth.identity}
                          handRaised={!!hands[t.participant.identity]}
                          isSpotlighted={spotlighted.includes(t.participant.identity)}
                          isLocallyPinned={localPins.includes(t.participant.identity)}
                          onLocalPin={() => setLocalPins([t.participant.identity])}
                          onUnpin={() => setLocalPins((p) => p.filter((x) => x !== t.participant.identity))}
                        />
                      </div>
                    ))}
                  </div>

                  <button
                    onClick={() => scrollFilmstrip("right")}
                    className="absolute right-1 z-20 flex h-7 w-7 items-center justify-center rounded-full bg-black/80 text-white shadow hover:bg-zinc-800 transition"
                    title="Next participants"
                  >
                    <IconChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              {/* Main Center Video Stage */}
              <div className="relative flex-1 flex items-center justify-center bg-black p-2 overflow-hidden">
                {speakerTile ? (
                  <div className="relative h-full w-full flex items-center justify-center">
                    <ParticipantTile
                      key={speakerTile.participant.identity}
                      trackRef={speakerTile}
                      isLocal={speakerTile.participant.identity === auth.identity}
                      handRaised={!!hands[speakerTile.participant.identity]}
                      isSpotlighted={spotlighted.includes(speakerTile.participant.identity)}
                      isLocallyPinned={localPins.includes(speakerTile.participant.identity)}
                      big
                      fill
                      onLocalPin={() => setLocalPins([speakerTile.participant.identity])}
                      onUnpin={() => setLocalPins((p) => p.filter((x) => x !== speakerTile.participant.identity))}
                    />

                    {/* Top-left "Remove Pin" button if pinned or spotlighted */}
                    {(localPins.includes(speakerTile.participant.identity) || spotlighted.includes(speakerTile.participant.identity)) && (
                      <div className="absolute top-3 left-3 z-20">
                        <button
                          onClick={() => {
                            setLocalPins((p) => p.filter((x) => x !== speakerTile.participant.identity));
                          }}
                          className="rounded bg-black/75 backdrop-blur border border-white/10 px-2.5 py-1 text-xs font-medium text-white shadow hover:bg-zinc-900 transition flex items-center gap-1.5"
                        >
                          <IconPin className="h-3 w-3 text-blue-400" />
                          Remove Pin
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center text-sm text-zinc-500">
                    Waiting for participants…
                  </div>
                )}
              </div>
            </div>
          ) : (
            /* Gallery Grid View */
            <div className="flex-1 overflow-y-auto p-3">
              {mainTiles.length > 0 && (
                <div className={mainTiles.length === 1 ? "mx-auto w-full max-w-4xl mb-3" : "grid grid-cols-2 gap-2.5 mb-3"}>
                  {mainTiles.map((t) => (
                    <ParticipantTile
                      key={t.participant.identity}
                      trackRef={t}
                      isLocal={t.participant.identity === auth.identity}
                      handRaised={!!hands[t.participant.identity]}
                      isSpotlighted={spotlighted.includes(t.participant.identity)}
                      isLocallyPinned={localPins.includes(t.participant.identity)}
                      big
                      onLocalPin={() => setLocalPins((p) => [...p, t.participant.identity])}
                      onUnpin={() => setLocalPins((p) => p.filter((x) => x !== t.participant.identity))}
                    />
                  ))}
                </div>
              )}
              <div className="grid auto-rows-min grid-cols-1 gap-2.5 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
                {pagedTiles.map((t) => (
                  <ParticipantTile
                    key={t.participant.identity}
                    trackRef={t}
                    isLocal={t.participant.identity === auth.identity}
                    handRaised={!!hands[t.participant.identity]}
                    isSpotlighted={false}
                    isLocallyPinned={localPins.includes(t.participant.identity)}
                    onLocalPin={() => setLocalPins((p) => [...p, t.participant.identity])}
                    onUnpin={() => setLocalPins((p) => p.filter((x) => x !== t.participant.identity))}
                  />
                ))}
              </div>
              {galleryPages > 1 && <GalleryPager page={safeGalleryPage} pages={galleryPages} onPage={setGalleryPage} />}
              {participants.length === 0 && (
                <div className="flex h-full items-center justify-center text-sm text-zinc-500 py-24">
                  Waiting for participants…
                </div>
              )}
            </div>
          )}
        </div>

        {/* Dockable side panel — full-screen overlay on phones, docked on desktop */}
        {tab !== "none" && (tab !== "chat" || user) && (
          <aside className="sidebar fixed inset-0 z-40 flex-col md:static md:z-0 md:flex md:w-80 border-l border-zinc-800 bg-[#121216] text-white shadow-2xl">
            <div className="sidebar-tabs border-b border-zinc-800 bg-[#0e0e11]">
              <button
                className={`sidebar-tab ${tab === "participants" ? "sidebar-tab-active" : ""}`}
                onClick={() => toggleTab("participants")}
              >
                Participants ({participants.length})
              </button>
              {isStaff && (
                <button
                  className={`relative sidebar-tab ${tab === "waiting" ? "sidebar-tab-active" : ""}`}
                  onClick={() => toggleTab("waiting")}
                >
                  Waiting ({waitingItems.length})
                  {tab !== "waiting" && waitingItems.length > 0 && (
                    <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-orange-500 animate-pulse" />
                  )}
                </button>
              )}
              {user && (
                <button
                  className={`relative sidebar-tab ${tab === "chat" ? "sidebar-tab-active" : ""}`}
                  onClick={() => toggleTab("chat")}
                >
                  Chat
                  {totalUnread > 0 && (
                    <span className="absolute right-1.5 top-1/2 flex h-4 min-w-4 -translate-y-1/2 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white">
                      {totalUnread > 99 ? "99+" : totalUnread}
                    </span>
                  )}
                </button>
              )}
              <button
                className="px-3 text-lg text-zinc-400 hover:text-white md:hidden"
                onClick={() => setTab("none")}
                title="Close panel"
              >
                ✕
              </button>
            </div>
            <div className="sidebar-body flex flex-col bg-[#121216]">
              {tab === "participants" && (
                <HostPanel
                  room={room}
                  identity={auth.identity}
                  mode="participants"
                  batchId={batchId}
                  isStaff={isStaff}
                  publish={send}
                  hands={hands}
                  roomState={{
                    hostEmail,
                    subhosts,
                    guests,
                    shareOk,
                    spotlight: spotlighted,
                    recordingActive,
                    streaming: streamingActive,
                    flags,
                  }}
                  waitingItems={waitingItems}
                  onWaitingAct={handleWaitingAct}
                />
              )}
              {tab === "waiting" && isStaff && (
                <HostPanel room={room} identity={auth.identity} mode="waiting" isStaff={isStaff} publish={send} hands={hands} roomState={{ hostEmail, subhosts, guests, shareOk, spotlight: spotlighted, recordingActive, streaming: streamingActive, flags }} waitingItems={waitingItems} onWaitingAct={handleWaitingAct} />
              )}
              {tab === "chat" && (user || auth.role === "guest") && (
                <ChatPanel
                  chat={chat}
                  identity={auth.identity}
                  participants={participants}
                  staffIds={staffIds}
                  isStaff={isStaff}
                  activeConv={activeConv}
                  onActiveConv={handleActiveConv}
                  unread={unread}
                  onSend={(text, to) => {
                    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
                    const msg: ChatMsg = {
                      id,
                      from: auth.identity,
                      name: user?.displayName || user?.email || auth.identity,
                      text,
                      to,
                      at: Date.now(),
                    };
                    // Optimistic local echo; the server broadcasts the
                    // canonical copy (deduped by id) and persists to Redis.
                    setChat((c) => [...c, msg].slice(-500));
                    api("/api/room/say", { body: { room, type: "chat", text, to, id } }).then((res) => {
                      if (!res.ok) setBanner(`Message not sent (${res.data?.error || res.status}).`);
                    });
                  }}
                />
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Zoom-style Dark Bottom Toolbar */}
      <footer className="ctlbar">
        {/* Left: Audio & Video Controls with Zoom Chevrons */}
        <div className="ctl-group-left gap-1 sm:gap-2">
          {!isListener && (
            <div className="ctl-btn-split relative">
              <button
                className={`ctl-btn ${micOn ? "" : "danger"}`}
                onClick={toggleMic}
                title={micOn ? "Mute" : "Unmute"}
              >
                <span className="ctl-btn-icon">
                  {micOn ? <IconMic className="h-5 w-5 text-zinc-100" /> : <IconMicOff className="h-5 w-5 text-red-500" />}
                </span>
                <span className="ctl-btn-label">{micOn ? "Mute" : "Unmute"}</span>
              </button>
              <button
                onClick={() => setAudioMenuOpen((v) => !v)}
                className="px-1 py-3 text-zinc-400 hover:text-white"
                title="Audio settings"
              >
                <IconChevronUp className="h-3.5 w-3.5" />
              </button>
              {audioMenuOpen && (
                <div className="fixed bottom-20 left-2 z-50 w-56 rounded-xl border border-zinc-700 bg-zinc-900 p-2 shadow-2xl text-xs text-zinc-200">
                  <p className="px-2 py-1 text-[10px] font-bold uppercase text-zinc-400">Audio Controls</p>
                  <button
                    onClick={() => {
                      setAudioMenuOpen(false);
                      toggleMic();
                    }}
                    className="w-full text-left px-2 py-1.5 rounded hover:bg-zinc-800 font-medium"
                  >
                    {micOn ? "Mute My Microphone" : "Unmute My Microphone"}
                  </button>
                  {isStaff && (
                    <>
                      <div className="my-1 border-t border-zinc-800" />
                      <button
                        onClick={() => {
                          setAudioMenuOpen(false);
                          api("/api/controls", { body: { action: "mute_all", room } });
                        }}
                        className="w-full text-left px-2 py-1.5 rounded hover:bg-zinc-800 text-red-400 font-medium"
                      >
                        Mute All Participants
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          )}

          {!isListener && (
            <div className="ctl-btn-split relative">
              <button
                className={`ctl-btn ${camOn ? "" : "danger"}`}
                onClick={toggleCam}
                title={camOn ? "Stop Video" : "Start Video"}
              >
                <span className="ctl-btn-icon">
                  {camOn ? <IconVideo className="h-5 w-5 text-zinc-100" /> : <IconVideoOff className="h-5 w-5 text-red-500" />}
                </span>
                <span className="ctl-btn-label">{camOn ? "Stop Video" : "Start Video"}</span>
              </button>
              <button
                onClick={() => setBgMenu((v) => !v)}
                className="px-1 py-3 text-zinc-400 hover:text-white"
                title="Virtual backgrounds"
              >
                <IconChevronUp className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        {/* Center: Participants, Chat, React, Share, Hand, More */}
        <div className="ctl-group-center">
          {/* Participants */}
          <button
            className={`ctl-btn ${tab === "participants" ? "active" : ""}`}
            onClick={() => toggleTab("participants")}
            title="Participants"
          >
            <span className="ctl-btn-icon relative">
              <IconUsers className="h-5 w-5" />
              <span className="absolute -top-1 -right-2 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-zinc-700 px-1 text-[9px] font-bold text-white">
                {participants.length}
              </span>
            </span>
            <span className="ctl-btn-label">Participants</span>
          </button>

          {/* Chat */}
          <button
            className={`ctl-btn ${tab === "chat" ? "active" : ""}`}
            onClick={() => toggleTab("chat")}
            title="Chat"
          >
            <span className="ctl-btn-icon relative">
              <IconMessage className="h-5 w-5" />
              {totalUnread > 0 && (
                <span className="absolute -top-1 -right-2 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-bold text-white animate-pulse">
                  {totalUnread > 99 ? "99+" : totalUnread}
                </span>
              )}
            </span>
            <span className="ctl-btn-label">Chat</span>
          </button>

          {/* Reactions matching Zoom */}
          <div className="relative">
            <button
              className={`ctl-btn ${reactOpen ? "active" : ""}`}
              onClick={() => setReactOpen((v) => !v)}
              title="Reactions"
            >
              <span className="ctl-btn-icon">
                <IconSmile className="h-5 w-5" />
              </span>
              <span className="ctl-btn-label">React</span>
            </button>
            {reactOpen && (
              <div className="fixed bottom-20 left-1/2 -translate-x-1/2 z-50 flex items-center gap-2 rounded-full border border-zinc-700 bg-zinc-900/95 backdrop-blur px-3.5 py-2 shadow-2xl">
                {["👍", "👏", "❤️", "😂", "😮", "🎉", "🙏"].map((emoji) => (
                  <button
                    key={emoji}
                    onClick={() => triggerReaction(emoji)}
                    className="text-2xl hover:scale-125 transition active:scale-95 p-1"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Share Screen */}
          {(auth.canShare || isStaff) && (
            <button
              className={`ctl-btn ${sharing ? "active text-emerald-400" : ""}`}
              onClick={toggleShare}
              title={sharing ? "Stop Sharing" : "Share Screen"}
            >
              <span className="ctl-btn-icon text-emerald-500">
                <IconScreenShare className="h-5 w-5" />
              </span>
              <span className="ctl-btn-label text-emerald-400">{sharing ? "Stop Share" : "Share"}</span>
            </button>
          )}

          {/* Raise Hand */}
          <button
            className={`ctl-btn ${handUp ? "active text-orange-400" : ""}`}
            onClick={toggleHand}
            title={handUp ? "Lower Hand" : "Raise Hand"}
          >
            <span className="ctl-btn-icon">
              <IconHand className={`h-5 w-5 ${handUp ? "text-orange-400" : ""}`} />
            </span>
            <span className="ctl-btn-label">{handUp ? "Lower Hand" : "Raise Hand"}</span>
          </button>

          {/* More menu (Host controls, Recording, Streaming, Backgrounds) */}
          <div className="relative">
            <button
              className={`ctl-btn ${moreMenuOpen ? "active" : ""}`}
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="More Options"
            >
              <span className="ctl-btn-icon">
                <IconMoreHorizontal className="h-5 w-5" />
              </span>
              <span className="ctl-btn-label">More</span>
            </button>
            {moreMenuOpen && (
              <div className="fixed bottom-20 right-1/4 z-50 w-64 rounded-xl border border-zinc-700 bg-zinc-900 p-2.5 shadow-2xl text-xs text-zinc-200">
                {isStaff && (
                  <>
                    <p className="px-2 py-1 text-[10px] font-bold uppercase text-zinc-400">Host Controls</p>
                    <label className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 hover:bg-zinc-800">
                      <span>Allow students to unmute</span>
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 accent-orange-500"
                        checked={flags.allowUnmute === true}
                        onChange={(e) => setFlag("allowUnmute", e.target.checked)}
                      />
                    </label>
                    <label className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 hover:bg-zinc-800">
                      <span>Allow screen sharing</span>
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 accent-orange-500"
                        checked={flags.allowShare === true}
                        onChange={(e) => setFlag("allowShare", e.target.checked)}
                      />
                    </label>
                    <div className="my-1 border-t border-zinc-800" />
                    <button
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-zinc-800"
                      disabled={!!recBusy}
                      onClick={async () => {
                        setMoreMenuOpen(false);
                        const action = recordingActive ? "stop" : "start";
                        setRecBusy(action === "start" ? "starting" : "stopping");
                        setRecordingActive(action === "start");
                        const res = await api("/api/egress", { body: { action, room } });
                        setRecBusy(null);
                        if (!res.ok) {
                          setRecordingActive(false);
                          setBanner(res.data?.detail || res.data?.error || "Recording failed");
                        }
                      }}
                    >
                      {recordingActive ? <IconStop className="h-3.5 w-3.5 text-red-500" /> : <IconRecord className="h-3.5 w-3.5 text-red-500" />}
                      <span>{recordingActive ? "Stop Recording" : "Record Audio (MP3)"}</span>
                    </button>
                    <div className="my-1 border-t border-zinc-800" />
                    <StreamControls identity={auth.identity} hostEmail={hostEmail} streaming={streamingActive} />
                    <div className="my-1 border-t border-zinc-800" />
                  </>
                )}
                <button
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-zinc-800"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setBgMenu(true);
                  }}
                >
                  <IconCamera className="h-3.5 w-3.5 text-zinc-300" />
                  <span>Virtual Backgrounds</span>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Right: Leave / End button matching Zoom */}
        <div className="ctl-group-right relative">
          {leaveMenu ? (
            <div className="fixed bottom-20 right-4 z-50 w-56 rounded-xl border border-zinc-700 bg-zinc-900 p-1.5 shadow-2xl">
              <button
                className="w-full rounded-lg px-3 py-2 text-left text-xs font-semibold text-red-400 hover:bg-red-950/60 transition"
                onClick={async () => {
                  setLeaveMenu(false);
                  try { sessionStorage.setItem("pc_left_intentional", "1"); } catch {}
                  await api("/api/controls", { body: { action: "end_class", room } });
                  if (auth.role === "host") {
                    window.location.replace("/admin");
                  } else {
                    window.location.href = "/?ended=1";
                  }
                }}
              >
                End Meeting for All
              </button>
              <button
                className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-zinc-300 hover:bg-zinc-800 transition"
                onClick={() => {
                  setLeaveMenu(false);
                  try { sessionStorage.setItem("pc_left_intentional", "1"); } catch {}
                  window.location.href = "/?left=1";
                }}
              >
                Leave Meeting
              </button>
              <button
                className="w-full rounded-lg px-3 py-1.5 text-center text-[11px] text-zinc-500 hover:text-zinc-300"
                onClick={() => setLeaveMenu(false)}
              >
                Cancel
              </button>
            </div>
          ) : null}
          <button
            className="ctl-leave-btn"
            onClick={() => {
              if (isStaff) setLeaveMenu((v) => !v);
              else {
                try { sessionStorage.setItem("pc_left_intentional", "1"); } catch {}
                window.location.href = "/?left=1";
              }
            }}
          >
            {isStaff ? "End" : "Leave"}
          </button>
        </div>

        {/* Virtual Backgrounds Modal Popover */}
        {bgMenu && (
          <div className="fixed bottom-20 left-12 sm:left-24 z-50 w-72 rounded-xl border border-zinc-700 bg-zinc-900 p-3 shadow-2xl text-white">
            <div className="flex items-center justify-between mb-2">
              <p className="text-xs font-semibold uppercase tracking-wide text-zinc-400">
                Virtual Background
              </p>
              <button onClick={() => setBgMenu(false)} className="text-zinc-400 hover:text-white">✕</button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <button
                className={`overflow-hidden rounded-lg border-2 transition ${bgMode === "off" ? "border-orange-500 ring-2 ring-orange-500/30" : "border-zinc-700 hover:border-zinc-500"}`}
                onClick={async () => {
                  setBgMenu(false);
                  await applyBackground("off");
                }}
              >
                <span className="flex h-12 items-center justify-center bg-zinc-800 text-xs text-zinc-300 font-medium">
                  None
                </span>
              </button>
              <button
                className={`overflow-hidden rounded-lg border-2 transition ${bgMode === "blur" ? "border-orange-500 ring-2 ring-orange-500/30" : "border-zinc-700 hover:border-zinc-500"}`}
                onClick={async () => {
                  setBgMenu(false);
                  await applyBackground("blur");
                }}
              >
                <span className="flex h-12 items-center justify-center bg-zinc-800 text-xs text-zinc-300 font-medium backdrop-blur">
                  Blur
                </span>
              </button>
              {[
                { url: "/backgrounds/dawn-river.svg", label: "Dawn" },
                { url: "/backgrounds/temple-glow.svg", label: "Temple" },
                { url: "/backgrounds/lotus-mist.svg", label: "Lotus" },
              ].map((bg) => (
                <button
                  key={bg.url}
                  className={`overflow-hidden rounded-lg border-2 transition ${bgMode === "image" && bgUrl === bg.url ? "border-orange-500 ring-2 ring-orange-500/30" : "border-zinc-700 hover:border-zinc-500"}`}
                  title={bg.label}
                  onClick={async () => {
                    setBgMenu(false);
                    await applyBackground("image", bg.url);
                  }}
                >
                  <img src={bg.url} alt={bg.label} className="h-12 w-full object-cover" />
                </button>
              ))}
            </div>
          </div>
        )}
      </footer>

      {/* Compliance modal: host asked for mic/camera */}
      {pending.length > 0 && localParticipant && (
        <ComplianceModal
          request={pending[0]}
          onAnswer={async (accepted) => {
            const req = pending[0];
            setPending((p) => p.slice(1));
            if (accepted) {
              if (req.type === "request_unmute") {
                await localParticipant.setMicrophoneEnabled(true);
                setMicOn(true);
              } else {
                await localParticipant.setCameraEnabled(true);
                setCamOn(true);
              }
            }
            send({ t: "ack", promptId: req.promptId, accepted, from: auth.identity });
          }}
        />
      )}
    </div>
  );
}

function GalleryPager({
  page,
  pages,
  onPage,
}: {
  page: number;
  pages: number;
  onPage: (p: number) => void;
}) {
  return (
    <div className="mt-3 flex items-center justify-center gap-3 text-xs text-slate-500">
      <button
        className="rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium shadow-sm transition hover:bg-slate-50 disabled:opacity-40"
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      >
        ‹ Prev
      </button>
      <span>
        Page {page + 1} / {pages}
      </span>
      <button
        className="rounded-lg border border-slate-200 bg-white px-3 py-1 font-medium shadow-sm transition hover:bg-slate-50 disabled:opacity-40"
        disabled={page >= pages - 1}
        onClick={() => onPage(page + 1)}
      >
        Next ›
      </button>
    </div>
  );
}

function ComplianceModal({
  request,
  onAnswer,
}: {
  request: PendingRequest;
  onAnswer: (accepted: boolean) => void;
}) {
  const text =
    request.type === "request_unmute"
      ? "Your teacher asks you to turn on your microphone."
      : "Your teacher asks you to turn on your camera.";
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
      <div className="card w-96 text-center shadow-xl">
        <p className="mb-4 font-medium">{text}</p>
        <div className="flex justify-center gap-3">
          <button className="btn-primary" onClick={() => onAnswer(true)}>
            Accept
          </button>
          <button className="btn-secondary" onClick={() => onAnswer(false)}>
            Deny
          </button>
        </div>
      </div>
    </div>
  );
}
