"use client";

import { useState } from "react";
import { VideoTrack, type TrackReferenceOrPlaceholder } from "@livekit/components-react";
import { IconAudioBars, IconHand, IconMic, IconMicOff, IconPin, IconStar } from "./Icons";

/**
 * Zoom-style video tile: name pill, mic status, green active-speaker outline,
 * hand icon, right-click/tap to pin locally.
 */
export default function ParticipantTile({
  trackRef,
  isLocal,
  handRaised,
  isSpotlighted,
  onLocalPin,
  onUnpin,
  isLocallyPinned,
  big,
  fill,
  thumbnail,
}: {
  trackRef: TrackReferenceOrPlaceholder;
  isLocal: boolean;
  handRaised: boolean;
  isSpotlighted: boolean;
  isLocallyPinned: boolean;
  onLocalPin?: () => void;
  onUnpin?: () => void;
  big?: boolean;
  /** Speaker view: fill the stage height and FIT the whole video (no crop). */
  fill?: boolean;
  /** Thumbnail mode for top filmstrip carousel */
  thumbnail?: boolean;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const participant = trackRef.participant;
  const micEnabled = participant.isMicrophoneEnabled;
  const speaking = (participant as { isSpeaking?: boolean }).isSpeaking && micEnabled;

  return (
    <div
      className={`group relative overflow-hidden rounded-lg sm:rounded-xl bg-[#0e0e12] transition-all select-none ${
        thumbnail ? "w-36 h-22 sm:w-48 sm:h-28 shrink-0 border" : fill ? "h-full w-full" : "aspect-video w-full border"
      } ${
        speaking
          ? "border-emerald-500 ring-2 ring-emerald-500/80 shadow-emerald-950/40 shadow-lg"
          : isSpotlighted || isLocallyPinned
            ? "border-orange-500 ring-1 ring-orange-500/60"
            : "border-zinc-800/80"
      }`}
      onContextMenu={(e) => {
        if (isLocal) return;
        e.preventDefault();
        setMenu({ x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY });
      }}
      onClick={() => menu && setMenu(null)}
    >
      <div className={fill ? "flex h-full w-full items-center justify-center bg-black" : "h-full w-full bg-black"}>
        {trackRef.publication ? (
          <VideoTrack
            trackRef={trackRef}
            className={fill ? "h-full w-full object-contain" : "h-full w-full object-cover"}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-[#18181d]">
            <div className={`avatar ${thumbnail ? "!h-10 !w-10 !text-sm" : "!h-16 !w-16 !text-xl"}`}>
              {participant.name?.slice(0, 2) || participant.identity.slice(0, 2)}
            </div>
          </div>
        )}
      </div>

      {/* Zoom-style participant name & status pill */}
      <div className="absolute bottom-1.5 left-1.5 max-w-[85%] flex items-center gap-1 rounded bg-black/70 backdrop-blur-sm px-1.5 py-0.5 text-[11px] font-medium text-white shadow-sm border border-white/10 truncate">
        {speaking ? (
          <IconAudioBars className="h-3 w-3 shrink-0 text-emerald-400 animate-pulse" title="Speaking" />
        ) : (
          <span title={micEnabled ? "Mic on" : "Muted"} className="shrink-0">
            {micEnabled ? (
              <IconMic className="h-3 w-3 text-emerald-400" />
            ) : (
              <IconMicOff className="h-3 w-3 text-red-500" />
            )}
          </span>
        )}
        {handRaised && <IconHand className="h-3 w-3 shrink-0 text-orange-400" title="Hand raised" />}
        {isSpotlighted && <IconStar className="h-3 w-3 shrink-0 text-orange-400" title="Spotlighted" />}
        {isLocallyPinned && <IconPin className="h-3 w-3 shrink-0 text-blue-400" title="Pinned" />}
        <span className="truncate">
          {participant.name || participant.identity}
          {isLocal ? " (You)" : ""}
        </span>
      </div>

      {/* Hover action for quick pin on hover (desktop) */}
      {!isLocal && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            if (isLocallyPinned) onUnpin?.();
            else onLocalPin?.();
          }}
          className="absolute top-1.5 right-1.5 opacity-0 group-hover:opacity-100 transition rounded bg-black/70 p-1 text-white hover:bg-zinc-800"
          title={isLocallyPinned ? "Unpin" : "Pin for me"}
        >
          <IconPin className={`h-3.5 w-3.5 ${isLocallyPinned ? "text-blue-400" : "text-zinc-300"}`} />
        </button>
      )}

      {menu && (
        <div
          className="absolute z-30 rounded-lg border border-zinc-700 bg-zinc-900 py-1 text-xs text-white shadow-2xl"
          style={{ left: Math.min(menu.x, 100), top: Math.min(menu.y, 60) }}
        >
          {isLocallyPinned ? (
            <button
              className="block w-full px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-800"
              onClick={() => {
                onUnpin?.();
                setMenu(null);
              }}
            >
              Unpin (local only)
            </button>
          ) : (
            <button
              className="block w-full px-3 py-1.5 text-left text-zinc-200 hover:bg-zinc-800"
              onClick={() => {
                onLocalPin?.();
                setMenu(null);
              }}
            >
              Pin for me
            </button>
          )}
        </div>
      )}
    </div>
  );
}
