"use client";

import { useState } from "react";
import { VideoTrack, type TrackReferenceOrPlaceholder } from "@livekit/components-react";
import { IconAudioBars, IconHand, IconMic, IconMicOff, IconPin, IconStar } from "./Icons";

/**
 * Calm warm-cream video tile: subtle border, clean name pill, speaking indicator,
 * hand icon, right-click or hover button to pin locally.
 */
export default function ParticipantTile({
  trackRef,
  isLocal,
  handRaised,
  isSpotlighted,
  onLocalPin,
  onUnpin,
  isLocallyPinned,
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
      className={`group relative overflow-hidden rounded-2xl bg-[#FFFDF9] transition-all select-none ${
        thumbnail
          ? "h-24 w-40 sm:h-28 sm:w-48 shrink-0 border"
          : fill
            ? "h-full w-full border"
            : "aspect-video w-full border"
      } ${
        speaking
          ? "border-emerald-500 ring-2 ring-emerald-500/35 shadow-sm"
          : isSpotlighted || isLocallyPinned
            ? "border-[#9E8869] ring-2 ring-[#E7DAC4] shadow-sm"
            : "border-[#EAE2D3] shadow-sm"
      }`}
      onContextMenu={(e) => {
        if (isLocal) return;
        e.preventDefault();
        setMenu({ x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY });
      }}
      onClick={() => menu && setMenu(null)}
    >
      <div
        className={
          fill
            ? "flex h-full w-full items-center justify-center bg-[#F3ECE0]"
            : "h-full w-full bg-[#F3ECE0]"
        }
      >
        {trackRef.publication ? (
          <VideoTrack
            trackRef={trackRef}
            className={fill ? "h-full w-full object-contain bg-[#1F1B17]" : "h-full w-full object-cover"}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-[#F6F0E6]">
            <div className={`avatar ${thumbnail ? "!h-10 !w-10 !text-xs" : "!h-16 !w-16 !text-lg"}`}>
              {(participant.name || participant.identity).slice(0, 2).toUpperCase()}
            </div>
          </div>
        )}
      </div>

      {/* Clean participant name & status pill */}
      <div className="absolute bottom-2 left-2 max-w-[85%] flex items-center gap-1.5 rounded-lg bg-[#FFFDF9]/90 backdrop-blur-sm px-2 py-0.5 text-[11px] font-medium text-[#2C241B] shadow-sm border border-[#EAE2D3] truncate">
        {speaking ? (
          <IconAudioBars className="h-3 w-3 shrink-0 text-emerald-600" title="Speaking" />
        ) : (
          <span title={micEnabled ? "Mic on" : "Muted"} className="shrink-0">
            {micEnabled ? (
              <IconMic className="h-3 w-3 text-emerald-600" />
            ) : (
              <IconMicOff className="h-3 w-3 text-red-500" />
            )}
          </span>
        )}
        {handRaised && <IconHand className="h-3 w-3 shrink-0 text-[#7A5E38]" title="Hand raised" />}
        {isSpotlighted && <IconStar className="h-3 w-3 shrink-0 text-[#7A5E38]" title="Spotlighted" />}
        {isLocallyPinned && <IconPin className="h-3 w-3 shrink-0 text-blue-600" title="Pinned" />}
        <span className="truncate">
          {participant.name || participant.identity}
          {isLocal ? " (You)" : ""}
        </span>
      </div>

      {/* Hover pin toggle */}
      {!isLocal && (
        <button
          onClick={(e) => {
            e.stopPropagation();
            if (isLocallyPinned) onUnpin?.();
            else onLocalPin?.();
          }}
          className="absolute top-2 right-2 opacity-0 group-hover:opacity-100 transition rounded-lg border border-[#EAE2D3] bg-[#FFFDF9]/90 p-1 text-[#4A3F33] shadow-sm hover:bg-[#F3ECE0]"
          title={isLocallyPinned ? "Unpin" : "Pin for me"}
        >
          <IconPin className={`h-3.5 w-3.5 ${isLocallyPinned ? "text-blue-600" : "text-[#5C4E3C]"}`} />
        </button>
      )}

      {menu && (
        <div
          className="absolute z-30 rounded-xl border border-[#EAE2D3] bg-[#FFFDF9] py-1 text-xs text-[#2C241B] shadow-xl"
          style={{ left: Math.min(menu.x, 100), top: Math.min(menu.y, 60) }}
        >
          {isLocallyPinned ? (
            <button
              className="block w-full px-3 py-1.5 text-left text-[#2C241B] hover:bg-[#F5EFE4]"
              onClick={() => {
                onUnpin?.();
                setMenu(null);
              }}
            >
              Unpin (local only)
            </button>
          ) : (
            <button
              className="block w-full px-3 py-1.5 text-left text-[#2C241B] hover:bg-[#F5EFE4]"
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
