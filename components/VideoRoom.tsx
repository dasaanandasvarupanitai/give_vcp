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
  IconChevronLeft,
  IconChevronRight,
  IconChevronUp,
  IconCopy,
  IconHand,
  IconInfo,
  IconMaximize,
  IconMessage,
  IconMic,
  IconMicOff,
  IconMoreHorizontal,
  IconPin,
  IconRecord,
  IconScreenShare,
  IconShieldCheck,
  IconSmile,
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

/** Stop every local hardware camera/mic MediaStreamTrack so the webcam/mic frees immediately. */
function stopLocalMediaTracks(room: Room | undefined, source?: Track.Source) {
  if (!room?.localParticipant) return;
  const pubs = Array.from(room.localParticipant.trackPublications.values());
  for (const pub of pubs) {
    if (source && pub.source !== source) continue;
    try {
      const mt = (pub.track as unknown as { mediaStreamTrack?: MediaStreamTrack } | undefined)
        ?.mediaStreamTrack;
      mt?.stop();
    } catch {
      /* ignore */
    }
  }
}

export default function VideoRoom({
  auth,
  room,
  batchId,
}: {
  auth: RoomAuth;
  room: string;
  batchId: string;
}) {
  const [reconnectNonce, setReconnectNonce] = useState(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const roomObj = useMemo(() => new Room({ adaptiveStream: true, dynacast: true }), [reconnectNonce]);
  const [token, setToken] = useState(auth.token);
  const [classEnded, setClassEnded] = useState(false);
  const [leftSelf, setLeftSelf] = useState(false);
  const [cameraKicked, setCameraKicked] = useState<{ reqId: string } | null>(null);
  const cameraKickedRef = useRef(cameraKicked);
  cameraKickedRef.current = cameraKicked;
  const leftSelfRef = useRef(leftSelf);
  leftSelfRef.current = leftSelf;

  useEffect(() => {
    try {
      sessionStorage.setItem("pc_last_batch", batchId || "");
      sessionStorage.setItem("pc_last_role", auth.role);
    } catch {}
  }, [batchId, auth.role]);

  const [authRefresh, setAuthRefresh] = useState<Partial<RoomAuth>>({});
  const applyTokenResponse = useCallback((d: Partial<RoomAuth>) => {
    if (d.token) setToken(d.token);
    setAuthRefresh((r) => ({ ...r, ...d }));
  }, []);
  const rejoinWithNewToken = useCallback(async () => {
    const res = await api("/api/token", { body: { room, batchId } });
    if (res.ok) applyTokenResponse(res.data);
  }, [room, batchId, applyTokenResponse]);
  const authEffective = useMemo(() => ({ ...auth, ...authRefresh }), [auth, authRefresh]);

  const [connLost, setConnLost] = useState<{ tries: number } | null>(null);
  const classEndedRef = useRef(classEnded);
  classEndedRef.current = classEnded;

  // Periodic & focus liveness check: if host ended the class (or a tab woke up
  // from sleep/bfcache), immediately disconnect and show the ended farewell.
  const verifyRoomLive = useCallback(async () => {
    if (classEndedRef.current) return true;
    try {
      const r = await fetch(`/api/room/live?room=${encodeURIComponent(room)}`, {
        cache: "no-store",
      });
      const j = (await r.json().catch(() => null)) as { live?: boolean | null } | null;
      if (j && j.live === false) {
        stopLocalMediaTracks(roomObj);
        void roomObj.disconnect(true).catch(() => {});
        setLeftSelf(false);
        setClassEnded(true);
        return false;
      }
    } catch {
      /* transient error */
    }
    return true;
  }, [room, roomObj]);

  useEffect(() => {
    const iv = setInterval(() => {
      void verifyRoomLive();
    }, 15_000);
    const onVis = () => {
      if (document.visibilityState === "visible") void verifyRoomLive();
    };
    const onPageHide = () => {
      stopLocalMediaTracks(roomObj);
      void roomObj.disconnect(true).catch(() => {});
    };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("pagehide", onPageHide);
    return () => {
      clearInterval(iv);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [verifyRoomLive, roomObj]);

  useEffect(() => {
    if (classEnded && auth.role === "host") {
      window.location.replace("/admin");
    }
  }, [classEnded, auth.role]);

  if (classEnded) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] p-6">
        <div className="card w-full max-w-md space-y-4 text-center">
          <img
            src="/logo.png"
            alt="Gauravani Institute"
            className="mx-auto h-16 w-16 rounded-2xl border border-[#EAE2D3] object-cover shadow-sm"
          />
          <h1 className="text-xl font-bold text-[#2C241B]">Hare Krishna</h1>
          <p className="text-sm font-medium text-[#6E5A40]">Please accept our respectful pranam.</p>
          <p className="text-xs text-[#8A7D6B]">All glories to Srila Prabhupada.</p>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
            Thank you for joining the class. The class has ended — you can close this page now.
          </div>
        </div>
      </div>
    );
  }

  if (cameraKicked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] p-6">
        <div className="card w-full max-w-md space-y-3 text-center">
          <h1 className="text-xl font-bold text-[#2C241B]">You were moved to the waiting room</h1>
          <p className="text-sm text-[#7A6E5D]">
            Your camera stayed off for more than 5 minutes. Turn your camera on — you can return
            right away.
          </p>
          {cameraKicked.reqId ? (
            <WaitingView reqId={cameraKicked.reqId} room={room} forceArmer />
          ) : (
            <p className="text-sm text-[#8A7D6B]">Waiting for the host…</p>
          )}
        </div>
      </div>
    );
  }

  if (leftSelf) {
    return (
      <LeftSelfView
        room={room}
        batchId={batchId}
        role={authEffective.role}
        onClassEnded={() => {
          setLeftSelf(false);
          setClassEnded(true);
        }}
        onRejoined={(fresh) => {
          try {
            sessionStorage.removeItem(`pc_av_${room}`);
            sessionStorage.removeItem("pc_left_intentional");
          } catch {}
          applyTokenResponse(fresh);
          setReconnectNonce((n) => n + 1);
          setLeftSelf(false);
        }}
      />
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
          try {
            sessionStorage.removeItem("pc_rejoin_tries");
            sessionStorage.removeItem("pc_left_intentional");
          } catch {}
          setConnLost(null);
        }}
        onDisconnected={() => {
          if (classEndedRef.current || cameraKickedRef.current || leftSelfRef.current) return;
          try {
            if (sessionStorage.getItem("pc_left_intentional")) {
              sessionStorage.removeItem("pc_left_intentional");
              return;
            }
          } catch {}
          // Before reloading on disconnect, check if the host actually ended the class.
          void (async () => {
            const live = await verifyRoomLive();
            if (!live) return;
            let tries = 0;
            try {
              tries = Number(sessionStorage.getItem("pc_rejoin_tries") || "0") + 1;
              sessionStorage.setItem("pc_rejoin_tries", String(tries));
            } catch {}
            setConnLost({ tries });
            if (tries <= 3) {
              setTimeout(() => window.location.reload(), 1200);
            }
          })();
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
          onClassEnded={() => {
            stopLocalMediaTracks(roomObj);
            void roomObj.disconnect(true).catch(() => {});
            setClassEnded(true);
          }}
          onLeaveSelf={async () => {
            try {
              sessionStorage.setItem("pc_left_intentional", "1");
            } catch {}
            stopLocalMediaTracks(roomObj);
            await roomObj.disconnect(true).catch(() => {});
            setLeftSelf(true);
          }}
          onBreakout={async (breakoutRoom: string) => {
            window.location.href = `/room/${encodeURIComponent(breakoutRoom)}?batch=${encodeURIComponent(
              batchId
            )}&authtoken=1`;
          }}
          onCameraKicked={(reqId: string) => {
            try {
              sessionStorage.removeItem(`pc_av_${room}`);
            } catch {}
            setCameraKicked({ reqId });
          }}
        />
      </LiveKitRoom>
      {connLost && (
        <div className="fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-[#FAF7F2]/95 px-6 text-center">
          <img
            src="/logo.png"
            alt="Gauravani Institute"
            className="h-14 w-14 rounded-2xl border border-[#EAE2D3] object-cover shadow-sm"
          />
          <p className="text-base font-semibold text-[#2C241B]">Connection lost</p>
          <p className="text-sm text-[#7A6E5D]">
            {connLost.tries <= 3 ? "Rejoining the class…" : "Please rejoin when your connection is ready."}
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

/**
 * Shown when a participant leaves a STILL-LIVE class on their own.
 * - Polls class liveness: if host ends the class, transitions to Hare Krishna farewell.
 * - Students must confirm their camera works before rejoining.
 */
function LeftSelfView({
  room,
  batchId,
  role,
  onClassEnded,
  onRejoined,
}: {
  room: string;
  batchId: string;
  role: RoomAuth["role"];
  onClassEnded: () => void;
  onRejoined: (fresh: Partial<RoomAuth>) => void;
}) {
  const mustHaveCamera = role === "student";
  const [camState, setCamState] = useState<"off" | "arming" | "ready">("off");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopPreview = useCallback(() => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  useEffect(() => stopPreview, [stopPreview]);

  useEffect(() => {
    const check = async () => {
      try {
        const r = await fetch(`/api/room/live?room=${encodeURIComponent(room)}`, {
          cache: "no-store",
        });
        const j = (await r.json().catch(() => null)) as { live?: boolean | null } | null;
        if (j && j.live === false) {
          stopPreview();
          onClassEnded();
        }
      } catch {
        /* ignore */
      }
    };
    const iv = setInterval(check, 5000);
    return () => clearInterval(iv);
  }, [room, onClassEnded, stopPreview]);

  const armCamera = async (): Promise<boolean> => {
    setCamState("arming");
    setError("");
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 360 } },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play().catch(() => {});
      }
      setCamState("ready");
      return true;
    } catch (err) {
      setCamState("off");
      const name = (err as { name?: string })?.name || "";
      if (name === "NotAllowedError" || name === "SecurityError") {
        setError("Camera permission is blocked. Allow camera access in your browser, then try again.");
      } else if (
        name === "NotReadableError" ||
        name === "AbortError" ||
        name === "OverconstrainedError"
      ) {
        setError("Your camera is busy in another app or browser tab. Close it there and try again.");
      } else {
        setError("Could not start your camera. Please check your camera and try again.");
      }
      return false;
    }
  };

  const handleRejoin = async () => {
    setBusy(true);
    setError("");
    if (mustHaveCamera && camState !== "ready") {
      const ok = await armCamera();
      if (!ok) {
        setBusy(false);
        return;
      }
    }
    // Release preview hardware track before LiveKit opens the camera.
    stopPreview();
    setCamState("off");

    try {
      const r = await fetch(`/api/room/live?room=${encodeURIComponent(room)}`, {
        cache: "no-store",
      });
      const j = (await r.json().catch(() => null)) as { live?: boolean | null } | null;
      if (j && j.live === false) {
        onClassEnded();
        return;
      }
    } catch {}

    const res =
      role === "guest" || role === "listener"
        ? await api("/api/waiting-room/enter", { body: { room } })
        : await api("/api/token", { body: { room, batchId } });

    setBusy(false);
    if (res.data?.error === "class_ended" || res.data?.error === "no_live_class") {
      onClassEnded();
      return;
    }
    if (res.ok && res.data?.token) {
      onRejoined(res.data as Partial<RoomAuth>);
      return;
    }
    setError(res.data?.detail || res.data?.error || "Could not rejoin the class right now.");
  };

  return (
    <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] p-6">
      <div className="card w-full max-w-md space-y-4 text-center">
        <img
          src="/logo.png"
          alt="Gauravani Institute"
          className="mx-auto h-14 w-14 rounded-2xl border border-[#EAE2D3] object-cover shadow-sm"
        />
        <div className="space-y-1">
          <h1 className="text-xl font-bold text-[#2C241B]">You left the class</h1>
          <p className="text-sm text-[#7A6E5D]">
            {mustHaveCamera
              ? "The class is still live. Make sure your camera is on to rejoin."
              : "The class is still live. You can rejoin whenever you're ready."}
          </p>
        </div>

        <video
          ref={videoRef}
          muted
          playsInline
          className={`mx-auto w-full max-w-xs rounded-xl border border-[#EAE2D3] bg-[#231F1B] ${
            camState === "ready" ? "" : "hidden"
          }`}
        />

        {mustHaveCamera && camState !== "ready" && (
          <button
            type="button"
            className="btn-secondary w-full py-2.5"
            onClick={armCamera}
            disabled={camState === "arming" || busy}
          >
            <IconVideo className="h-4 w-4" />
            {camState === "arming" ? "Starting camera…" : "Turn on camera preview"}
          </button>
        )}

        <button
          type="button"
          className="btn-primary w-full py-2.5"
          onClick={handleRejoin}
          disabled={busy || camState === "arming"}
        >
          {busy
            ? "Rejoining…"
            : mustHaveCamera && camState !== "ready"
              ? "Turn on camera & Rejoin class"
              : "Rejoin class"}
        </button>

        {error && (
          <p className="rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
            {error}
          </p>
        )}
      </div>
    </div>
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
  onLeaveSelf,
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
  onLeaveSelf: () => void;
  onBreakout: (breakoutRoom: string, breakoutToken: string) => void;
  onCameraKicked: (reqId: string) => void;
}) {
  const isStaff = auth.role === "host" || auth.role === "subhost";
  const isListener = auth.role === "listener";
  const isGuest = auth.role === "guest";
  const { localParticipant } = useLocalParticipant();
  const participants = useParticipants();
  const { user } = useFirebaseUser();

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
        ? savedAv.mic && (isStaff || auth.flags?.allowUnmute === true)
        : !isListener && !auth.startMuted
  );
  const [camOn, setCamOn] = useState(
    () => (savedAv.cam !== undefined ? savedAv.cam : !isListener && !isGuest)
  );
  const [unmuteGranted, setUnmuteGranted] = useState(false);
  const [handUp, setHandUp] = useState(false);
  const [tab, setTab] = useState<"none" | "participants" | "chat" | "waiting">("none");
  const [view, setView] = useState<"gallery" | "speaker">("gallery");
  const [viewManual, setViewManual] = useState(false);
  useEffect(() => {
    if (!viewManual) setView(participants.length > 12 ? "speaker" : "gallery");
  }, [participants.length, viewManual]);

  const [leaveMenu, setLeaveMenu] = useState(false);
  const [bgMenu, setBgMenu] = useState(false);
  const [bgUrl, setBgUrl] = useState<string | null>(null);
  const [sharing, setSharing] = useState(false);
  const [recBusy, setRecBusy] = useState<null | "starting" | "stopping">(null);
  const [bgMode, setBgMode] = useState<"off" | "blur" | "image">("off");
  const [pending, setPending] = useState<PendingRequest[]>([]);
  const [banner, setBanner] = useState("");
  const [waitingItems, setWaitingItems] = useState<WaitingItem[]>([]);
  const [localPins, setLocalPins] = useState<string[]>([]);

  useEffect(() => {
    try {
      if (sessionStorage.getItem("pc_link_copied") === room) {
        sessionStorage.removeItem("pc_link_copied");
        setBanner("New meeting link copied — share with students");
        const t = setTimeout(() => setBanner(""), 5000);
        return () => clearTimeout(t);
      }
    } catch {}
  }, [room]);

  const showBanner = useCallback((msg: string, ms = 5000) => {
    setBanner(msg);
    if (ms > 0) {
      setTimeout(() => setBanner((cur) => (cur === msg ? "" : cur)), ms);
    }
  }, []);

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
  const [unread, setUnread] = useState<Record<string, number>>({});
  const [activeConv, setActiveConv] = useState<string | null>(null);

  const setFlag = (name: "autoMute" | "allowUnmute" | "allowShare", value: boolean) => {
    setFlags((f) => ({ ...f, [name]: value }));
    if (name === "allowUnmute" && !value) setUnmuteGranted(false);
    api("/api/controls", { body: { action: "set_flags", room, payload: { [name]: value } } });
  };

  const staffIds = useMemo(
    () => [...new Set([hostEmail, ...subhosts].filter(Boolean))],
    [hostEmail, subhosts]
  );

  const tracks = useTracks([Track.Source.Camera], { updateOnlyOn: [] });
  const screens = useTracks([Track.Source.ScreenShare], { updateOnlyOn: [] });

  // Keep micOn / camOn synchronized with the ACTUAL LiveKit local track state,
  // so hardware failure or remote mute never leaves the UI button out of sync.
  useEffect(() => {
    if (!roomObj) return;
    const syncLocal = () => {
      const lp = roomObj.localParticipant;
      if (!lp) return;
      setCamOn(lp.isCameraEnabled);
      setMicOn(lp.isMicrophoneEnabled);
    };
    const onMediaErr = (err: Error) => {
      console.warn("[media] device error:", err);
      syncLocal();
      const name = (err as { name?: string })?.name || "";
      if (name === "NotReadableError" || /busy|use/i.test(err.message)) {
        showBanner("Camera/mic is busy in another tab or app. Close it there and click Start Video.");
      } else if (name === "NotAllowedError" || /permission|denied/i.test(err.message)) {
        showBanner("Browser blocked camera or microphone permission.");
      }
    };
    syncLocal();
    roomObj.on(RoomEvent.Connected, syncLocal);
    roomObj.on(RoomEvent.LocalTrackPublished, syncLocal);
    roomObj.on(RoomEvent.LocalTrackUnpublished, syncLocal);
    roomObj.on(RoomEvent.TrackMuted, syncLocal);
    roomObj.on(RoomEvent.TrackUnmuted, syncLocal);
    roomObj.on(RoomEvent.MediaDevicesError, onMediaErr);
    return () => {
      roomObj.off(RoomEvent.Connected, syncLocal);
      roomObj.off(RoomEvent.LocalTrackPublished, syncLocal);
      roomObj.off(RoomEvent.LocalTrackUnpublished, syncLocal);
      roomObj.off(RoomEvent.TrackMuted, syncLocal);
      roomObj.off(RoomEvent.TrackUnmuted, syncLocal);
      roomObj.off(RoomEvent.MediaDevicesError, onMediaErr);
    };
  }, [roomObj, showBanner]);

  // ---------- data channel ----------
  const chatRef = useRef<ChatMsg[]>([]);
  const handsRef = useRef<Record<string, boolean>>({});
  const tabRef = useRef(tab);
  const activeConvRef = useRef(activeConv);
  chatRef.current = chat;
  handsRef.current = hands;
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

  useEffect(() => {
    if (!roomObj || !user) return;
    let cancelled = false;
    (async () => {
      const res = await api(`/api/room/state?room=${encodeURIComponent(room)}`, { method: "GET" });
      if (cancelled || !res.ok || !res.data) return;
      const d = res.data as {
        chat?: ChatMsg[];
        hands?: Record<string, boolean>;
        spotlight?: string[];
        flags?: { autoMute?: boolean; allowUnmute?: boolean; allowShare?: boolean };
        recording?: boolean;
        streaming?: boolean;
      };
      if (Array.isArray(d.chat) && d.chat.length) setChat((c) => (c.length ? c : (d.chat as ChatMsg[])));
      if (d.hands) {
        setHands((h) => ({ ...d.hands, ...h }));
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
    const onBinaryOrText = async (payload: Uint8Array) => {
      let msg: ChannelMsg;
      try {
        msg = JSON.parse(new TextDecoder().decode(payload)) as ChannelMsg;
      } catch {
        return;
      }
      switch (msg.t) {
        case "chat": {
          if (msg.to !== "*" && msg.to !== auth.identity && msg.from !== auth.identity) return;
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
          if (msg.type === "request_unmute") setUnmuteGranted(true);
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
          if (msg.detail) showBanner(msg.detail);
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
          if (msg.flags) {
            setFlags(msg.flags);
            if (!msg.flags.allowUnmute) setUnmuteGranted(false);
          }
          break;
        }
        case "refresh": {
          if (msg.skipStaff && (auth.role === "host" || auth.role === "subhost")) return;
          await onPromoted();
          break;
        }
        case "promote": {
          showBanner("You are now a co-host");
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
          try {
            await localParticipant?.setCameraEnabled(false);
            stopLocalMediaTracks(roomObj, Track.Source.Camera);
          } catch {}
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
  }, [
    roomObj,
    localParticipant,
    auth.identity,
    auth.role,
    isListener,
    onPromoted,
    onClassEnded,
    onBreakout,
    onCameraKicked,
    showBanner,
  ]);

  useEffect(() => {
    if (!user || isListener) return;
    const beat = () => api("/api/heartbeat", { body: { room } });
    beat();
    const iv = setInterval(beat, 30 * 1000);
    return () => clearInterval(iv);
  }, [room, user, isListener]);

  // Virtual background pipeline
  const processorRef = useRef<BackgroundProcessor | null>(null);
  const rawTrackRef = useRef<MediaStreamTrack | null>(null);
  const processedPubRef = useRef<unknown>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);

  const ensureProcessor = useCallback(async () => {
    if (processorRef.current) return processorRef.current;
    const p = await BackgroundProcessor.create();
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
        if (raw && raw.readyState === "live") {
          try {
            await lp.publishTrack(raw, { source: Track.Source.Camera });
          } catch {}
        }
        return;
      }
      const processor = await ensureProcessor();
      if (!processor) {
        showBanner("Virtual background unavailable (model not loaded).");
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
      if (!rawTrackRef.current || rawTrackRef.current.readyState !== "live") {
        rawTrackRef.current = (current.mediaStreamTrack || current) as MediaStreamTrack;
      }
      if (processedPubRef.current) return;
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
        showBanner("Could not apply virtual background.");
      }
    },
    [localParticipant, ensureProcessor, showBanner]
  );

  useEffect(() => {
    return () => {
      processorRef.current?.stop();
    };
  }, []);

  const toggleMic = async () => {
    const lp = localParticipant;
    if (!lp) return;
    if (!micOn && !isStaff && flags.allowUnmute === false && !unmuteGranted) {
      showBanner("The host has disabled unmuting.");
      return;
    }
    const next = !micOn;
    try {
      await lp.setMicrophoneEnabled(next);
      setMicOn(lp.isMicrophoneEnabled);
      saveAv({ mic: lp.isMicrophoneEnabled });
    } catch (err) {
      console.warn("[mic] toggle failed:", err);
      setMicOn(lp.isMicrophoneEnabled);
      showBanner("Could not turn on microphone — check browser permissions or host mute lock.");
    }
  };

  const toggleCam = async () => {
    const lp = localParticipant;
    if (!lp) return;
    const currentlyLive = lp.isCameraEnabled;
    const next = !currentlyLive;
    if (!next) {
      processorRef.current?.stop();
      setBgMode("off");
      try {
        const pub = lp.getTrackPublication(Track.Source.Camera);
        if (pub?.track) {
          await lp.unpublishTrack(pub.track as any, true).catch(() => {});
        }
        await lp.setCameraEnabled(false).catch(() => {});
        rawTrackRef.current?.stop();
        rawTrackRef.current = null;
        processedPubRef.current = null;
        stopLocalMediaTracks(roomObj, Track.Source.Camera);
      } finally {
        setCamOn(false);
        saveAv({ cam: false });
      }
      return;
    }

    try {
      await lp.setCameraEnabled(true);
      const active = lp.isCameraEnabled;
      setCamOn(active);
      saveAv({ cam: active });
      if (!active) {
        showBanner("Camera could not start — check if another browser or app is using it.");
      }
    } catch (err) {
      console.warn("[cam] start failed:", err);
      const name = (err as { name?: string })?.name || "";
      setCamOn(false);
      saveAv({ cam: false });
      showBanner(
        name === "NotAllowedError"
          ? "Camera permission is blocked in this browser."
          : "Camera is busy in another browser or app — turn it off there, then click Start Video."
      );
    }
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
      showBanner("Screen sharing was blocked.");
      setSharing(false);
    }
  };

  const toggleHand = async () => {
    const next = !handUp;
    setHandUp(next);
    setHands((h) => ({ ...h, [auth.identity]: next }));
    const res = await api("/api/room/say", { body: { room, type: "hand", raised: next } });
    if (!res.ok) {
      showBanner(res.data?.error === "not_in_room" ? "Rejoin the class to raise your hand." : "Could not send hand raise.");
    }
  };

  useEffect(() => {
    if (tab === "chat" && activeConv) setUnread((u) => (u[activeConv] ? { ...u, [activeConv]: 0 } : u));
  }, [tab, activeConv]);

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
      const tok = await idToken();
      if (stopped) return;
      if (!tok) {
        retry = setTimeout(connect, 4000);
        return;
      }
      es = new EventSource(
        `/api/waiting-room/stream?room=${encodeURIComponent(room)}&token=${encodeURIComponent(tok)}`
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

  const handleWaitingAct = useCallback(
    async (action: "admit" | "deny", reqId: string) => {
      setWaitingItems((w) => w.filter((x) => x.id !== reqId));
      const res = await api("/api/waiting-room/manage", { body: { action, room, reqId } });
      if (!res.ok) {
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

  const mainIds = useMemo(() => [...new Set([...spotlighted, ...localPins])], [spotlighted, localPins]);
  const totalUnread = useMemo(() => Object.values(unread).reduce((a, b) => a + b, 0), [unread]);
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

  const GALLERY_PAGE_SIZE = 16;
  const [galleryPage, setGalleryPage] = useState(0);
  const galleryPages = Math.max(1, Math.ceil(gridTiles.length / GALLERY_PAGE_SIZE));
  const safeGalleryPage = Math.min(galleryPage, galleryPages - 1);
  const pagedTiles = gridTiles.slice(
    safeGalleryPage * GALLERY_PAGE_SIZE,
    safeGalleryPage * GALLERY_PAGE_SIZE + GALLERY_PAGE_SIZE
  );

  const toggleTab = (t: "participants" | "chat" | "waiting") => setTab((cur) => (cur === t ? "none" : t));

  return (
    <div className="room-root flex flex-col bg-[#FAF7F2] text-[#2C241B]">
      {/* Warm Cream Header */}
      <header className="zoom-header">
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <div className="relative">
            <button
              onClick={() => setInfoOpen((v) => !v)}
              className="flex h-8 w-8 items-center justify-center rounded-xl border border-transparent text-[#5C4E3C] transition hover:border-[#EAE2D3] hover:bg-[#F5EFE4] hover:text-[#2C241B]"
              title="Meeting Information"
            >
              <IconInfo className="h-4 w-4" />
            </button>
            {infoOpen && (
              <div className="absolute left-0 top-10 z-50 w-72 rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] p-3.5 shadow-xl text-xs text-[#2C241B]">
                <div className="flex items-center justify-between border-b border-[#EAE2D3] pb-2">
                  <span className="font-semibold text-[#2C241B]">Meeting Info</span>
                  <button onClick={() => setInfoOpen(false)} className="text-[#7A6E5D] hover:text-[#2C241B]">
                    ✕
                  </button>
                </div>
                <div className="mt-2.5 space-y-2.5">
                  <div>
                    <p className="text-[10px] font-bold uppercase text-[#8A7D6B]">Topic</p>
                    <p className="truncate font-medium text-[#2C241B]">{auth.batchName || room}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase text-[#8A7D6B]">Host</p>
                    <p className="truncate text-[#5C4E3C]">{hostEmail || "Teacher"}</p>
                  </div>
                  <div>
                    <p className="text-[10px] font-bold uppercase text-[#8A7D6B]">Meeting ID</p>
                    <p className="truncate font-mono text-[#5C4E3C]">{room}</p>
                  </div>
                  <div className="pt-1">
                    <button
                      onClick={() => {
                        const link = `${window.location.origin}/join?room=${encodeURIComponent(room)}`;
                        navigator.clipboard.writeText(link);
                        setCopiedLink(true);
                        setTimeout(() => setCopiedLink(false), 2000);
                      }}
                      className="btn-secondary w-full py-1.5 text-xs font-medium"
                    >
                      <IconCopy className="h-3.5 w-3.5" />
                      {copiedLink ? "Link Copied!" : "Copy Meeting Link"}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="flex items-center text-emerald-600" title="Secured classroom session">
            <IconShieldCheck className="h-4 w-4" />
          </div>

          <div className="min-w-0">
            <h1 className="truncate text-xs font-semibold tracking-tight text-[#2C241B] sm:text-sm">
              {auth.batchName
                ? auth.batchName
                : hostEmail
                  ? `${hostEmail.split("@")[0]}'s Class`
                  : room}
            </h1>
          </div>
        </div>

        {/* Center Status Badges */}
        <div className="hidden items-center gap-2 sm:flex">
          {recordingActive && (
            <span className="zoom-badge zoom-badge-red">
              <span className="h-2 w-2 rounded-full bg-red-500" />
              Recording
            </span>
          )}
          {streamingActive && (
            <span className="zoom-badge zoom-badge-red">
              <span className="h-2 w-2 rounded-full bg-red-500" />
              Live
            </span>
          )}
          {screens.length > 0 && <span className="zoom-badge zoom-badge-active">Screen Shared</span>}
          {banner && <span className="zoom-badge">{banner}</span>}
        </div>

        {/* Right: View Selector & Fullscreen */}
        <div className="flex items-center gap-1.5">
          <div className="flex items-center rounded-xl border border-[#EAE2D3] bg-[#F5EFE4] p-0.5">
            <button
              onClick={() => {
                setViewManual(true);
                setView("speaker");
              }}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                view === "speaker"
                  ? "bg-white text-[#2C241B] shadow-sm"
                  : "text-[#7A6E5D] hover:text-[#2C241B]"
              }`}
            >
              Speaker
            </button>
            <button
              onClick={() => {
                setViewManual(true);
                setView("gallery");
              }}
              className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                view === "gallery"
                  ? "bg-white text-[#2C241B] shadow-sm"
                  : "text-[#7A6E5D] hover:text-[#2C241B]"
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
            className="flex h-8 w-8 items-center justify-center rounded-xl text-[#6E6252] transition hover:bg-[#F3ECE0] hover:text-[#2C241B]"
            title="Toggle fullscreen"
          >
            <IconMaximize className="h-4 w-4" />
          </button>
        </div>
      </header>

      {/* Mobile banner */}
      {banner && (
        <div className="border-b border-[#EAE2D3] bg-[#F5EFE4] px-3 py-1.5 text-center text-xs font-medium text-[#5C4830] sm:hidden">
          {banner}
        </div>
      )}

      <div className="relative flex flex-1 overflow-hidden">
        {/* Main Stage */}
        <div className="zoom-stage">
          {reactions.length > 0 && (
            <div className="pointer-events-none absolute bottom-6 left-5 z-40 flex flex-col gap-1.5">
              {reactions.map((r) => (
                <div
                  key={r.id}
                  className="flex items-center gap-2 rounded-full border border-[#EAE2D3] bg-[#FFFDF9]/95 px-3 py-1 text-[#2C241B] shadow-sm backdrop-blur-sm"
                >
                  <span className="text-base">{r.emoji}</span>
                  {r.name && <span className="text-xs font-medium text-[#5C4E3C]">{r.name}</span>}
                </div>
              ))}
            </div>
          )}

          {screens.length > 0 ? (
            <div className="flex flex-1 flex-col overflow-hidden">
              <div className="relative flex flex-1 items-center justify-center overflow-hidden p-3">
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
              <div className="zoom-filmstrip border-t border-[#EAE2D3]">
                <div ref={filmstripRef} className="zoom-filmstrip-scroll w-full px-4">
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
            <div className="flex flex-1 flex-col overflow-hidden">
              {allTiles.length > 1 && (
                <div className="zoom-filmstrip">
                  <button
                    onClick={() => scrollFilmstrip("left")}
                    className="absolute left-2 z-20 flex h-7 w-7 items-center justify-center rounded-full border border-[#EAE2D3] bg-[#FFFDF9] text-[#2C241B] shadow-sm transition hover:bg-[#F3ECE0]"
                    title="Previous participants"
                  >
                    <IconChevronLeft className="h-4 w-4" />
                  </button>

                  <div ref={filmstripRef} className="zoom-filmstrip-scroll w-full px-9">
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
                    className="absolute right-2 z-20 flex h-7 w-7 items-center justify-center rounded-full border border-[#EAE2D3] bg-[#FFFDF9] text-[#2C241B] shadow-sm transition hover:bg-[#F3ECE0]"
                    title="Next participants"
                  >
                    <IconChevronRight className="h-4 w-4" />
                  </button>
                </div>
              )}

              <div className="relative flex flex-1 items-center justify-center overflow-hidden p-3">
                {speakerTile ? (
                  <div className="relative flex h-full w-full items-center justify-center">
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
                      onUnpin={() =>
                        setLocalPins((p) => p.filter((x) => x !== speakerTile.participant.identity))
                      }
                    />

                    {(localPins.includes(speakerTile.participant.identity) ||
                      spotlighted.includes(speakerTile.participant.identity)) && (
                      <div className="absolute left-3 top-3 z-20">
                        <button
                          onClick={() => {
                            setLocalPins((p) =>
                              p.filter((x) => x !== speakerTile.participant.identity)
                            );
                          }}
                          className="flex items-center gap-1.5 rounded-xl border border-[#EAE2D3] bg-[#FFFDF9]/90 px-2.5 py-1 text-xs font-medium text-[#2C241B] shadow-sm backdrop-blur-sm transition hover:bg-[#F3ECE0]"
                        >
                          <IconPin className="h-3 w-3 text-blue-600" />
                          Remove Pin
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="flex h-full items-center justify-center text-sm text-[#8A7D6B]">
                    Waiting for participants…
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto p-3 sm:p-4">
              {mainTiles.length > 0 && (
                <div
                  className={
                    mainTiles.length === 1
                      ? "mx-auto mb-3 w-full max-w-4xl"
                      : "mb-3 grid grid-cols-2 gap-3"
                  }
                >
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
              <div className="grid auto-rows-min grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-4">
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
              {galleryPages > 1 && (
                <GalleryPager page={safeGalleryPage} pages={galleryPages} onPage={setGalleryPage} />
              )}
              {participants.length === 0 && (
                <div className="flex h-full items-center justify-center py-24 text-sm text-[#8A7D6B]">
                  Waiting for participants…
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right Dockable Sidebar */}
        {tab !== "none" && (tab !== "chat" || user) && (
          <aside className="sidebar fixed inset-0 z-40 flex-col md:static md:z-0 md:flex md:w-80 shadow-xl md:shadow-none">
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
                  Waiting ({waitingItems.length})
                  {tab !== "waiting" && waitingItems.length > 0 && (
                    <span className="absolute right-1.5 top-1.5 h-2 w-2 rounded-full bg-emerald-500" />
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
                    <span className="absolute right-1.5 top-1/2 flex h-4 min-w-4 -translate-y-1/2 items-center justify-center rounded-full bg-[#2C241B] px-1 text-[10px] font-bold text-[#FAF7F2]">
                      {totalUnread > 99 ? "99+" : totalUnread}
                    </span>
                  )}
                </button>
              )}
              <button
                className="px-3 text-lg text-[#7A6E5D] hover:text-[#2C241B] md:hidden"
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
                <HostPanel
                  room={room}
                  identity={auth.identity}
                  mode="waiting"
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
                    setChat((c) => [...c, msg].slice(-500));
                    api("/api/room/say", { body: { room, type: "chat", text, to, id } }).then((res) => {
                      if (!res.ok) showBanner(`Message not sent (${res.data?.error || res.status}).`);
                    });
                  }}
                />
              )}
            </div>
          </aside>
        )}
      </div>

      {/* Warm Cream Bottom Toolbar */}
      <footer className="ctlbar">
        <div className="ctl-group-left gap-1 sm:gap-2">
          {!isListener && (
            <div className="ctl-btn-split relative">
              <button
                className={`ctl-btn ${micOn ? "" : "danger"}`}
                onClick={toggleMic}
                title={micOn ? "Mute" : "Unmute"}
              >
                <span className="ctl-btn-icon">
                  {micOn ? (
                    <IconMic className="h-5 w-5 text-[#2C241B]" />
                  ) : (
                    <IconMicOff className="h-5 w-5 text-red-600" />
                  )}
                </span>
                <span className="ctl-btn-label">{micOn ? "Mute" : "Unmute"}</span>
              </button>
              <button
                onClick={() => setAudioMenuOpen((v) => !v)}
                className="px-1 py-3 text-[#7A6E5D] hover:text-[#2C241B]"
                title="Audio settings"
              >
                <IconChevronUp className="h-3.5 w-3.5" />
              </button>
              {audioMenuOpen && (
                <div className="fixed bottom-20 left-2 z-50 w-56 rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] p-2 text-xs text-[#2C241B] shadow-xl">
                  <p className="px-2 py-1 text-[10px] font-bold uppercase text-[#8A7D6B]">
                    Audio Controls
                  </p>
                  <button
                    onClick={() => {
                      setAudioMenuOpen(false);
                      void toggleMic();
                    }}
                    className="w-full rounded-lg px-2 py-1.5 text-left font-medium hover:bg-[#F5EFE4]"
                  >
                    {micOn ? "Mute My Microphone" : "Unmute My Microphone"}
                  </button>
                  {isStaff && (
                    <>
                      <div className="my-1 border-t border-[#EAE2D3]" />
                      <button
                        onClick={() => {
                          setAudioMenuOpen(false);
                          api("/api/controls", { body: { action: "mute_all", room } });
                        }}
                        className="w-full rounded-lg px-2 py-1.5 text-left font-medium text-red-600 hover:bg-red-50"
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
                  {camOn ? (
                    <IconVideo className="h-5 w-5 text-[#2C241B]" />
                  ) : (
                    <IconVideoOff className="h-5 w-5 text-red-600" />
                  )}
                </span>
                <span className="ctl-btn-label">{camOn ? "Stop Video" : "Start Video"}</span>
              </button>
              <button
                onClick={() => setBgMenu((v) => !v)}
                className="px-1 py-3 text-[#7A6E5D] hover:text-[#2C241B]"
                title="Virtual backgrounds"
              >
                <IconChevronUp className="h-3.5 w-3.5" />
              </button>
            </div>
          )}
        </div>

        <div className="ctl-group-center">
          <button
            className={`ctl-btn ${tab === "participants" ? "active" : ""}`}
            onClick={() => toggleTab("participants")}
            title="Participants"
          >
            <span className="ctl-btn-icon relative">
              <IconUsers className="h-5 w-5" />
              <span className="absolute -right-2 -top-1 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-[#EFE6D5] px-1 text-[9px] font-bold text-[#2C241B] ring-1 ring-[#DFD2BC]">
                {participants.length}
              </span>
            </span>
            <span className="ctl-btn-label">Participants</span>
          </button>

          <button
            className={`ctl-btn ${tab === "chat" ? "active" : ""}`}
            onClick={() => toggleTab("chat")}
            title="Chat"
          >
            <span className="ctl-btn-icon relative">
              <IconMessage className="h-5 w-5" />
              {totalUnread > 0 && (
                <span className="absolute -right-2 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-[#2C241B] px-1 text-[10px] font-bold text-[#FAF7F2]">
                  {totalUnread > 99 ? "99+" : totalUnread}
                </span>
              )}
            </span>
            <span className="ctl-btn-label">Chat</span>
          </button>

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
              <div className="fixed bottom-20 left-1/2 z-50 flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-[#EAE2D3] bg-[#FFFDF9] px-3 py-1.5 shadow-xl">
                {["👍", "👏", "❤️", "🙏", "🎉"].map((emoji) => (
                  <button
                    key={emoji}
                    onClick={() => triggerReaction(emoji)}
                    className="rounded-full p-1.5 text-xl transition hover:bg-[#F3ECE0]"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
            )}
          </div>

          {(auth.canShare || isStaff) && (
            <button
              className={`ctl-btn ${sharing ? "active" : ""}`}
              onClick={toggleShare}
              title={sharing ? "Stop Sharing" : "Share Screen"}
            >
              <span className="ctl-btn-icon text-emerald-700">
                <IconScreenShare className="h-5 w-5" />
              </span>
              <span className="ctl-btn-label text-emerald-700">
                {sharing ? "Stop Share" : "Share"}
              </span>
            </button>
          )}

          <button
            className={`ctl-btn ${handUp ? "active" : ""}`}
            onClick={toggleHand}
            title={handUp ? "Lower Hand" : "Raise Hand"}
          >
            <span className="ctl-btn-icon">
              <IconHand className={`h-5 w-5 ${handUp ? "text-[#7A5E38]" : ""}`} />
            </span>
            <span className="ctl-btn-label">{handUp ? "Lower Hand" : "Raise Hand"}</span>
          </button>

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
              <div className="fixed bottom-20 right-4 sm:right-1/4 z-50 w-64 rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] p-2.5 text-xs text-[#2C241B] shadow-xl">
                {isStaff && (
                  <>
                    <p className="px-2 py-1 text-[10px] font-bold uppercase text-[#8A7D6B]">
                      Host Controls
                    </p>
                    <label className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 hover:bg-[#F5EFE4]">
                      <span>Allow students to unmute</span>
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 accent-[#2C241B]"
                        checked={flags.allowUnmute === true}
                        onChange={(e) => setFlag("allowUnmute", e.target.checked)}
                      />
                    </label>
                    <label className="flex cursor-pointer items-center justify-between rounded-lg px-2 py-1.5 hover:bg-[#F5EFE4]">
                      <span>Allow screen sharing</span>
                      <input
                        type="checkbox"
                        className="h-3.5 w-3.5 accent-[#2C241B]"
                        checked={flags.allowShare === true}
                        onChange={(e) => setFlag("allowShare", e.target.checked)}
                      />
                    </label>
                    <div className="my-1 border-t border-[#EAE2D3]" />
                    <button
                      className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[#F5EFE4]"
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
                          showBanner(res.data?.detail || res.data?.error || "Recording failed");
                        }
                      }}
                    >
                      {recordingActive ? (
                        <IconStop className="h-3.5 w-3.5 text-red-600" />
                      ) : (
                        <IconRecord className="h-3.5 w-3.5 text-red-600" />
                      )}
                      <span>{recordingActive ? "Stop Recording" : "Record Audio (MP3)"}</span>
                    </button>
                    <div className="my-1 border-t border-[#EAE2D3]" />
                    <StreamControls
                      identity={auth.identity}
                      hostEmail={hostEmail}
                      streaming={streamingActive}
                    />
                    <div className="my-1 border-t border-[#EAE2D3]" />
                  </>
                )}
                <button
                  className="flex w-full items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-[#F5EFE4]"
                  onClick={() => {
                    setMoreMenuOpen(false);
                    setBgMenu(true);
                  }}
                >
                  <IconCamera className="h-3.5 w-3.5 text-[#5C4E3C]" />
                  <span>Virtual Backgrounds</span>
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="ctl-group-right relative">
          {leaveMenu ? (
            <div className="fixed bottom-20 right-4 z-50 w-56 rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] p-1.5 shadow-xl">
              <button
                className="w-full rounded-xl px-3 py-2 text-left text-xs font-semibold text-red-600 transition hover:bg-red-50"
                onClick={async () => {
                  setLeaveMenu(false);
                  try {
                    sessionStorage.setItem("pc_left_intentional", "1");
                  } catch {}
                  await api("/api/controls", { body: { action: "end_class", room } });
                  if (auth.role === "host") {
                    window.location.replace("/admin");
                  } else {
                    onClassEnded();
                  }
                }}
              >
                End Meeting for All
              </button>
              <button
                className="w-full rounded-xl px-3 py-2 text-left text-xs font-medium text-[#2C241B] transition hover:bg-[#F5EFE4]"
                onClick={() => {
                  setLeaveMenu(false);
                  onLeaveSelf();
                }}
              >
                Leave Meeting
              </button>
              <button
                className="w-full rounded-xl px-3 py-1.5 text-center text-[11px] text-[#8A7D6B] hover:text-[#2C241B]"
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
              else onLeaveSelf();
            }}
          >
            {isStaff ? "End" : "Leave"}
          </button>
        </div>

        {/* Virtual Backgrounds Popover */}
        {bgMenu && (
          <div className="fixed bottom-20 left-12 z-50 w-72 rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] p-3 text-[#2C241B] shadow-xl sm:left-24">
            <div className="mb-2 flex items-center justify-between">
              <p className="text-xs font-semibold uppercase tracking-wide text-[#7A6E5D]">
                Virtual Background
              </p>
              <button onClick={() => setBgMenu(false)} className="text-[#7A6E5D] hover:text-[#2C241B]">
                ✕
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2">
              <button
                className={`overflow-hidden rounded-xl border-2 transition ${
                  bgMode === "off"
                    ? "border-[#2C241B]"
                    : "border-[#EAE2D3] hover:border-[#C9B79C]"
                }`}
                onClick={async () => {
                  setBgMenu(false);
                  await applyBackground("off");
                }}
              >
                <span className="flex h-12 items-center justify-center bg-[#F5EFE4] text-xs font-medium text-[#2C241B]">
                  None
                </span>
              </button>
              <button
                className={`overflow-hidden rounded-xl border-2 transition ${
                  bgMode === "blur"
                    ? "border-[#2C241B]"
                    : "border-[#EAE2D3] hover:border-[#C9B79C]"
                }`}
                onClick={async () => {
                  setBgMenu(false);
                  await applyBackground("blur");
                }}
              >
                <span className="flex h-12 items-center justify-center bg-[#EFE6D5] text-xs font-medium text-[#2C241B]">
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
                  className={`overflow-hidden rounded-xl border-2 transition ${
                    bgMode === "image" && bgUrl === bg.url
                      ? "border-[#2C241B]"
                      : "border-[#EAE2D3] hover:border-[#C9B79C]"
                  }`}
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

      {pending.length > 0 && localParticipant && (
        <ComplianceModal
          request={pending[0]}
          onAnswer={async (accepted) => {
            const req = pending[0];
            setPending((p) => p.slice(1));
            if (accepted) {
              if (req.type === "request_unmute") {
                setUnmuteGranted(true);
                try {
                  await localParticipant.setMicrophoneEnabled(true);
                  setMicOn(localParticipant.isMicrophoneEnabled);
                } catch (err) {
                  console.warn("[prompt] unmute failed:", err);
                  showBanner("Could not unmute — check browser microphone permissions.");
                }
              } else {
                try {
                  await localParticipant.setCameraEnabled(true);
                  setCamOn(localParticipant.isCameraEnabled);
                } catch (err) {
                  console.warn("[prompt] camera failed:", err);
                  showBanner("Could not start camera — check browser camera permissions.");
                }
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
    <div className="mt-4 flex items-center justify-center gap-3 text-xs text-[#7A6E5D]">
      <button
        className="btn-secondary px-3 py-1 text-xs"
        disabled={page === 0}
        onClick={() => onPage(page - 1)}
      >
        ‹ Prev
      </button>
      <span>
        Page {page + 1} / {pages}
      </span>
      <button
        className="btn-secondary px-3 py-1 text-xs"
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
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#2C241B]/25 backdrop-blur-sm p-4">
      <div className="card w-full max-w-sm text-center shadow-xl">
        <p className="mb-4 text-sm font-medium text-[#2C241B]">{text}</p>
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
