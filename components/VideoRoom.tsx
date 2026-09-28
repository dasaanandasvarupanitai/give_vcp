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
  IconCamera,
  IconHand,
  IconLeave,
  IconMaximize,
  IconMessage,
  IconMic,
  IconMicOff,
  IconRecord,
  IconScreenShare,
  IconShield,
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
    <div className="room-root flex flex-col bg-white">
      <header className="room-header">
        <div className="flex min-w-0 items-center gap-3">
          <img
            src="/logo.png"
            alt="Gauravani Institute"
            className="h-8 w-8 shrink-0 rounded-full"
          />
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold leading-tight text-slate-900">
              {auth.batchName || room}
            </h1>
            <p className="hidden text-xs text-slate-500 sm:block">
              {auth.role}
              {recordingActive ? " · recording" : ""}
            </p>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {screens.length > 0 && (
            <span className="badge badge-brand">
              {screens[0].participant.name || "Someone"} is sharing screen
            </span>
          )}
          {recordingActive && <span className="badge badge-red">● Recording</span>}
          {streamingActive && <span className="badge badge-red">● Live on air</span>}
          {banner && <span className="badge badge-brand">{banner}</span>}
        </div>
      </header>

      <div className="relative flex flex-1 overflow-hidden">
        <div className="stage relative">
          {/* Floating stage controls, Zoom-style top-right */}
          <div className="absolute right-2 top-2 z-10 flex gap-1 rounded-lg bg-white/95 p-1 shadow">
            <button
              className={`rounded px-2.5 py-1 text-xs font-medium ${view === "speaker" ? "bg-orange-500 text-white" : "text-slate-600 hover:bg-slate-100"}`}
              onClick={() => {
                setViewManual(true);
                setView("speaker");
              }}
            >
              Speaker
            </button>
            <button
              className={`rounded px-2.5 py-1 text-xs font-medium ${view === "gallery" ? "bg-orange-500 text-white" : "text-slate-600 hover:bg-slate-100"}`}
              onClick={() => {
                setViewManual(true);
                setView("gallery");
              }}
            >
              Gallery
            </button>
            <button
              className="rounded px-2.5 py-1 text-slate-600 hover:bg-slate-100"
              title="Full screen"
              onClick={() => {
                if (document.fullscreenElement) document.exitFullscreen();
                else document.documentElement.requestFullscreen().catch(() => {});
              }}
            >
              <IconMaximize className="h-4 w-4" />
            </button>
          </div>

          {screens.length > 0 ? (
            <>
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
              <div className="mt-3 grid auto-rows-min grid-cols-4 gap-2 sm:grid-cols-6 lg:grid-cols-8">
                {pagedTiles.map((t) => (
                  <ParticipantTile
                    key={t.participant.identity}
                    trackRef={t}
                    isLocal={t.participant.identity === auth.identity}
                    handRaised={!!hands[t.participant.identity]}
                    isSpotlighted={false}
                    isLocallyPinned={false}
                  />
                ))}
              </div>
              {galleryPages > 1 && <GalleryPager page={safeGalleryPage} pages={galleryPages} onPage={setGalleryPage} />}
            </>
          ) : view === "speaker" && speakerTile ? (
            <div className="flex h-full w-full items-center justify-center">
              <ParticipantTile
                key={speakerTile.participant.identity}
                trackRef={speakerTile}
                isLocal={speakerTile.participant.identity === auth.identity}
                handRaised={!!hands[speakerTile.participant.identity]}
                isSpotlighted={spotlighted.includes(speakerTile.participant.identity)}
                isLocallyPinned={localPins.includes(speakerTile.participant.identity)}
                big
                fill
                onLocalPin={() => setLocalPins((p) => [...p, speakerTile.participant.identity])}
                onUnpin={() => setLocalPins((p) => p.filter((x) => x !== speakerTile.participant.identity))}
              />
            </div>
          ) : (
            <>
              {mainTiles.length > 0 && (
                <div className={mainTiles.length === 1 ? "mx-auto w-full max-w-4xl" : "grid grid-cols-2 gap-3"}>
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
              <div className="grid auto-rows-min grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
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
            </>
          )}
          {participants.length === 0 && (
            <div className="flex h-full items-center justify-center text-sm text-slate-400">
              Waiting for participants…
            </div>
          )}
        </div>

        {/* Dockable side panel — full-screen overlay on phones, docked on desktop */}
        {tab !== "none" && (tab !== "chat" || user) && (
          <aside className="sidebar fixed inset-0 z-40 flex-col md:static md:z-0 md:flex md:w-80">
            <div className="sidebar-tabs">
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
                  Waiting room ({waitingItems.length})
                  {tab !== "waiting" && waitingItems.length > 0 && (
                    <span className="absolute right-1 top-1 h-2 w-2 rounded-full bg-orange-500" />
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
                    <span className="absolute right-1.5 top-1/2 flex h-4 min-w-4 -translate-y-1/2 items-center justify-center rounded-full bg-orange-500 px-1 text-[10px] font-bold text-white">
                      {totalUnread > 99 ? "99+" : totalUnread}
                    </span>
                  )}
                </button>
              )}
              <button
                className="px-3 text-lg text-slate-400 hover:text-slate-700 md:hidden"
                onClick={() => setTab("none")}
                title="Close panel"
              >
                ✕
              </button>
            </div>
            <div className="sidebar-body flex flex-col">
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

      {/* Zoom-style bottom toolbar */}
      <footer className="ctlbar">
        {!isListener && (
          <button
            className={`ctl ${micOn ? "" : "ctl-off"}`}
            onClick={toggleMic}
            title={micOn ? "Mute microphone" : "Unmute microphone"}
          >
            {micOn ? <IconMic className="ctl-icon h-5 w-5" /> : <IconMicOff className="ctl-icon h-5 w-5" />}
            <span className="ctl-label">{micOn ? "Mute" : "Unmute"}</span>
          </button>
        )}
        {!isListener && (
          <button
            className={`ctl ${camOn ? "" : "ctl-off"}`}
            onClick={toggleCam}
            title={camOn ? "Stop camera" : "Start camera"}
          >
            {camOn ? <IconVideo className="ctl-icon h-5 w-5" /> : <IconVideoOff className="ctl-icon h-5 w-5" />}
            <span className="ctl-label">{camOn ? "Stop video" : "Start video"}</span>
          </button>
        )}
        <button
          className={`ctl ${handUp ? "ctl-active" : ""}`}
          onClick={toggleHand}
          title={handUp ? "Lower hand" : "Raise hand"}
        >
          <IconHand className={`ctl-icon h-5 w-5 ${handUp ? "rotate-12" : ""}`} />
          <span className="ctl-label">{handUp ? "Lower hand" : "Raise hand"}</span>
        </button>
        <button
          className={`ctl ${tab === "participants" ? "ctl-active" : ""}`}
          onClick={() => toggleTab("participants")}
          title="Participants"
        >
          <IconUsers className="ctl-icon h-5 w-5" />
          <span className="ctl-label">Participants ({participants.length})</span>
        </button>
        {user && (
          <button
            className={`ctl relative ${tab === "chat" ? "ctl-active" : ""}`}
            onClick={() => toggleTab("chat")}
            title="Chat"
          >
            <IconMessage className="ctl-icon h-5 w-5" />
            <span className="ctl-label">Chat</span>
            {totalUnread > 0 && (
              <span className="absolute right-1 top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-orange-500 px-1 text-[10px] font-bold text-white md:right-0.5 md:top-0.5">
                {totalUnread > 99 ? "99+" : totalUnread}
              </span>
            )}
          </button>
        )}
        {(auth.canShare || isStaff) && (
          <button
            className={`ctl ${sharing ? "ctl-active" : ""}`}
            onClick={toggleShare}
            title={sharing ? "Stop sharing" : "Share your screen"}
          >
            <IconScreenShare className="ctl-icon h-5 w-5" />
            <span className="ctl-label">{sharing ? "Stop share" : "Share"}</span>
          </button>
        )}
        {isStaff && (
          <div className="relative">
            <button
              className={`ctl ${hostMenu ? "ctl-active" : ""}`}
              onClick={() => {
                setHostMenu((v) => !v);
                setBgMenu(false);
              }}
              title="Host tools"
            >
              <IconShield className="ctl-icon h-5 w-5" />
              <span className="ctl-label">Host tools</span>
            </button>
            {hostMenu && (
              <div className="fixed bottom-20 left-1/2 z-50 w-72 -translate-x-1/2 rounded-xl border border-slate-200 bg-white p-2 shadow-xl">
                <label className="flex cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-sm hover:bg-slate-100">
                  <span>Allow students to unmute</span>
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-orange-500"
                    checked={flags.allowUnmute === true}
                    onChange={(e) => setFlag("allowUnmute", e.target.checked)}
                  />
                </label>
                <label className="flex cursor-pointer items-center justify-between rounded-lg px-3 py-2 text-sm hover:bg-slate-100">
                  <span>Allow students to share screen</span>
                  <input
                    type="checkbox"
                    className="h-4 w-4 accent-orange-500"
                    checked={flags.allowShare === true}
                    onChange={(e) => setFlag("allowShare", e.target.checked)}
                  />
                </label>
                <div className="my-1 border-t border-slate-100" />
                <button
                  className="flex w-full items-center gap-2.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-left text-sm shadow-sm transition hover:border-orange-300 hover:bg-orange-50"
                  disabled={!!recBusy}
                  onClick={async () => {
                    if (recBusy) return;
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
                  {recBusy === "starting" || recBusy === "stopping" ? "…" : recordingActive ? (
                    <IconStop className="h-4 w-4 text-red-500" />
                  ) : (
                    <IconRecord className="h-4 w-4 text-red-500" />
                  )}
                  {recBusy === "starting"
                    ? "Starting…"
                    : recBusy === "stopping"
                      ? "Stopping…"
                      : recordingActive
                        ? "Stop recording"
                        : "Record class audio"}
                </button>
                <div className="my-1 border-t border-slate-100" />
                <StreamControls identity={auth.identity} hostEmail={hostEmail} streaming={streamingActive} />
              </div>
            )}
          </div>
        )}
        {!isListener && (
          <div className="relative">
            <button
              className={`ctl ${bgMenu ? "ctl-active" : ""}`}
              onClick={() => {
                setBgMenu((v) => !v);
                setHostMenu(false);
              }}
              title="Virtual background"
            >
              <IconCamera className="ctl-icon h-5 w-5" />
              <span className="ctl-label">Background</span>
            </button>
            {bgMenu && (
              <div className="fixed bottom-20 left-1/2 z-50 w-64 -translate-x-1/2 rounded-xl border border-slate-200 bg-white p-3 shadow-xl">
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                  Background
                </p>
                <div className="grid grid-cols-3 gap-2">
                  <button
                    className={`overflow-hidden rounded-lg border-2 ${bgMode === "off" ? "border-orange-500" : "border-slate-200"}`}
                    onClick={async () => {
                      setBgMenu(false);
                      await applyBackground("off");
                    }}
                  >
                    <span className="flex h-14 items-center justify-center bg-slate-100 text-xs text-slate-500">
                      None
                    </span>
                  </button>
                  <button
                    className={`overflow-hidden rounded-lg border-2 ${bgMode === "blur" ? "border-orange-500" : "border-slate-200"}`}
                    onClick={async () => {
                      setBgMenu(false);
                      await applyBackground("blur");
                    }}
                  >
                    <span className="flex h-14 items-center justify-center bg-slate-200 text-xs text-slate-500 backdrop-blur">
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
                      className={`overflow-hidden rounded-lg border-2 ${bgMode === "image" && bgUrl === bg.url ? "border-orange-500" : "border-slate-200"}`}
                      title={bg.label}
                      onClick={async () => {
                        setBgMenu(false);
                        await applyBackground("image", bg.url);
                      }}
                    >
                      <img src={bg.url} alt={bg.label} className="h-14 w-full object-cover" />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
        {/* Zoom Leave/End split — one red button, host gets the choice */}
        <div className="relative ml-auto flex">
          {leaveMenu ? (
            <div className="fixed bottom-20 right-4 z-50 w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-xl">
              <button
                className="w-full rounded-lg px-3 py-2.5 text-left text-sm font-medium text-red-600 hover:bg-red-50"
                onClick={async () => {
                  setLeaveMenu(false);
                  try { sessionStorage.setItem("pc_left_intentional", "1"); } catch {}
                  // end_class archives everything server-side (chat, camera
                  // stats, sessions) — the client no longer writes a shallow
                  // ClassArchive doc first (that race broke reports).
                  await api("/api/controls", { body: { action: "end_class", room } });
                  if (auth.role === "host") {
                    window.location.replace("/admin");
                  } else {
                    window.location.href = "/?ended=1";
                  }
                }}
              >
                End class for everyone
              </button>
              <button
                className="w-full rounded-lg px-3 py-2.5 text-left text-sm text-slate-700 hover:bg-slate-100"
                onClick={() => {
                  setLeaveMenu(false);
                  try { sessionStorage.setItem("pc_left_intentional", "1"); } catch {}
                  window.location.href = "/?left=1";
                }}
              >
                Leave class
              </button>
            </div>
          ) : null}
          <button
            className="ctl-leave flex items-center gap-2"
            onClick={() => {
              if (isStaff) setLeaveMenu((v) => !v);
              else {
                try { sessionStorage.setItem("pc_left_intentional", "1"); } catch {}
                window.location.href = "/?left=1";
              }
            }}
          >
            <IconLeave className="h-4 w-4" />
            {isStaff ? "End" : "Leave"}
          </button>
        </div>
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
