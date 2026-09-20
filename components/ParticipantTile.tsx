"use client";

import { useState } from "react";
import { VideoTrack, type TrackReferenceOrPlaceholder } from "@livekit/components-react";
import { IconHand, IconMic, IconMicOff, IconPin, IconStar } from "./Icons";

/**
 * One video tile: name, mic/camera status, hand icon, right-click to pin
 * locally. Local pin state is owned by the parent so right-click stays local.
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
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const participant = trackRef.participant;
  const micEnabled = participant.isMicrophoneEnabled;
  const speaking = (participant as { isSpeaking?: boolean }).isSpeaking && micEnabled;

  return (
    <div
      className={`relative overflow-hidden rounded-xl border-2 bg-slate-900 shadow-sm transition-colors ${
        fill ? "h-full w-full" : ""
      } ${
        isSpotlighted || big
          ? "border-orange-500"
          : speaking
            ? "border-orange-400"
            : "border-transparent"
      }`}
      onContextMenu={(e) => {
        if (isLocal) return;
        e.preventDefault();
        setMenu({ x: e.nativeEvent.offsetX, y: e.nativeEvent.offsetY });
      }}
      onClick={() => menu && setMenu(null)}
    >
      <div className={fill ? "flex h-full w-full items-center justify-center" : "aspect-video w-full"}>
        {trackRef.publication ? (
          <VideoTrack
            trackRef={trackRef}
            className={fill ? "h-full w-full object-contain" : "h-full w-full object-cover"}
          />
        ) : (
          <div className="flex h-full w-full items-center justify-center bg-slate-800">
            <div className="avatar !h-16 !w-16 !text-xl">
              {participant.name?.slice(0, 2) || participant.identity.slice(0, 2)}
            </div>
          </div>
        )}
      </div>

      <div className="absolute bottom-2 left-2 flex items-center gap-1.5 rounded-full bg-white/95 px-2.5 py-1 text-xs font-medium text-slate-800 shadow">
        <span title={micEnabled ? "mic on" : "muted"}>
          {micEnabled ? (
            <IconMic className="h-3.5 w-3.5 text-emerald-600" />
          ) : (
            <IconMicOff className="h-3.5 w-3.5 text-red-500" />
          )}
        </span>
        {handRaised && <IconHand className="h-3.5 w-3.5 text-orange-500" title="hand raised" />}
        {isSpotlighted && <IconStar className="h-3.5 w-3.5 text-orange-500" />}
        {isLocallyPinned && <IconPin className="h-3.5 w-3.5 text-slate-500" />}
        <span className="truncate">
          {participant.name || participant.identity}
          {isLocal ? " (you)" : ""}
        </span>
      </div>

      {menu && (
        <div
          className="absolute z-20 rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-xl"
          style={{ left: menu.x, top: menu.y }}
        >
          {isLocallyPinned ? (
            <button
              className="block w-full px-4 py-2 text-left text-slate-700 hover:bg-slate-100"
              onClick={() => {
                onUnpin?.();
                setMenu(null);
              }}
            >
              Unpin (local only)
            </button>
          ) : (
            <button
              className="block w-full px-4 py-2 text-left text-slate-700 hover:bg-slate-100"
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
