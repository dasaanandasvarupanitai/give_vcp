"use client";

import { useEffect, useState } from "react";
import { useParticipants } from "@livekit/components-react";
import { api } from "@/lib/client-auth";
import { IconHand, IconMic, IconMicOff, IconSearch, IconStar, IconVideo, IconVideoOff } from "./Icons";
import type { ChannelMsg } from "@/components/VideoRoom";

export interface WaitingItem {
  id: string;
  name: string;
  type: string;
  reason: string;
  email?: string;
}

export interface RoomState {
  hostEmail: string;
  subhosts: string[];
  guests: string[];
  shareOk: string[];
  spotlight: string[];
  recordingActive: boolean;
  streaming?: boolean;
  flags: { autoMute?: boolean; allowUnmute?: boolean; allowShare?: boolean };
}

/**
 * Zoom-style side panels.
 *  - "participants": search, roster with status icons, host/co-host tags,
 *    per-row "More ▾" actions, Invite link. Realtime actions ride the data
 *    channel (spotlight, prompts) or the staff API (mute/kick/co-host/guest).
 *  - "waiting": waiting-room monitor via SSE push (no polling).
 */
export default function HostPanel({
  room,
  identity,
  mode,
  batchId,
  isStaff,
  publish,
  roomState,
  hands,
  waitingItems,
  onWaitingAct,
}: {
  room: string;
  identity: string;
  mode: "participants" | "waiting";
  batchId?: string;
  isStaff: boolean;
  publish: (msg: ChannelMsg, destinations?: string[]) => void;
  roomState: RoomState;
  hands: Record<string, boolean>;
  waitingItems: WaitingItem[];
  onWaitingAct: (action: "admit" | "deny", reqId: string) => void;
}) {
  const participants = useParticipants();
  const [breakoutN, setBreakoutN] = useState(1);
  const [search, setSearch] = useState("");
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const staffIds = new Set(
    [roomState.hostEmail, ...roomState.subhosts].filter(Boolean) as string[]
  );
  const shareOk = roomState.shareOk || [];
  const guests = roomState.guests || [];

  const act = (body: Record<string, unknown>) => api("/api/controls", { body: { room, ...body } });

  const toggleSpotlight = async (id: string) => {
    const cur = roomState.spotlight;
    const next = cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id].slice(-2);
    publish({ t: "spotlight", targets: next });
    await act({ action: "spotlight", payload: { targets: next } });
  };

  if (mode === "waiting") {
    const students = waitingItems.filter((w) => w.type !== "guest");
    const guests = waitingItems.filter((w) => w.type === "guest");
    const row = (w: WaitingItem, subtitle: string) => (
      <div
        key={w.id}
        className="flex items-center justify-between gap-2 border-b border-slate-100 px-3 py-2.5"
      >
        <div className="min-w-0">
          <p className="truncate font-medium">{w.name}</p>
          <p className="text-xs text-slate-500">{subtitle}</p>
        </div>
        <span className="flex shrink-0 gap-1.5">
          <button className="btn-primary px-3 py-1.5 text-xs" onClick={() => onWaitingAct("admit", w.id)}>
            Admit
          </button>
          <button className="btn-secondary px-3 py-1.5 text-xs" onClick={() => onWaitingAct("deny", w.id)}>
            Deny
          </button>
        </span>
      </div>
    );
    return (
      <div className="flex flex-col text-sm">
        {students.length > 0 && (
          <>
            <p className="px-3 pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
              Students — readmission ({students.length})
            </p>
            {students.map((w) =>
              row(w, w.reason === "host_removed" ? "Removed by host — asked to return" : "Kicked — camera was off")
            )}
          </>
        )}
        {guests.length > 0 && (
          <>
            <p className="px-3 pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-slate-400">
              Guests — listeners ({guests.length})
            </p>
            {guests.map((w) => row(w, "Not on this batch's roster"))}
          </>
        )}
        {waitingItems.length === 0 && (
          <p className="px-3 py-6 text-center text-slate-400">Nobody is waiting.</p>
        )}
      </div>
    );
  }

  const filtered = participants.filter((p) =>
    (p.name || p.identity).toLowerCase().includes(search.trim().toLowerCase())
  );

  const invite = async () => {
    const url = `${window.location.origin}/join?batch=${encodeURIComponent(batchId || "")}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy the invite link:", url);
    }
  };

  return (
    <div className="flex h-full flex-col text-sm">
      {isStaff && (
        <div className="p-3 pb-2">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              className="input py-1.5 pl-8 text-xs"
              placeholder="Search participants…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </div>
        </div>
      )}

      <div className="flex-1 overflow-y-auto">
        {filtered.map((p) => {
          const pStaff = staffIds.has(p.identity);
          const isCo = p.identity !== roomState.hostEmail && pStaff && p.identity !== identity;
          return (
            <div
              key={p.identity}
              className="group relative flex items-center gap-2.5 border-b border-slate-100 px-3 py-2.5 hover:bg-slate-50"
            >
              <span className="w-4 shrink-0 text-center" title={p.isMicrophoneEnabled ? "mic on" : "muted"}>
                {p.isMicrophoneEnabled ? (
                  <IconMic className="mx-auto h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <IconMicOff className="mx-auto h-3.5 w-3.5 text-red-500" />
                )}
              </span>
              <span className="w-4 shrink-0 text-center" title={p.isCameraEnabled ? "camera on" : "camera off"}>
                {p.isCameraEnabled ? (
                  <IconVideo className="mx-auto h-3.5 w-3.5 text-slate-600" />
                ) : (
                  <IconVideoOff className="mx-auto h-3.5 w-3.5 text-red-500" />
                )}
              </span>
              {roomState.spotlight.includes(p.identity) && (
                <IconStar className="h-3.5 w-3.5 shrink-0 text-orange-500" />
              )}
              {hands[p.identity] && (
                <IconHand className="h-3.5 w-3.5 shrink-0 text-orange-500" title="hand raised" />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-slate-900">
                  {p.name || p.identity}
                  {p.identity === identity && <span className="font-normal text-slate-400"> (me)</span>}
                  {p.identity === roomState.hostEmail && (
                    <span className="badge badge-brand ml-1.5">Host</span>
                  )}
                  {isCo && <span className="badge badge-brand ml-1.5">Co-host</span>}
                  {guests.includes(p.identity) && (
                    <span className="badge ml-1.5 bg-slate-100 text-slate-600">Guest</span>
                  )}
                  {shareOk.includes(p.identity) && (
                    <span className="badge ml-1.5 bg-emerald-50 text-emerald-600">can share</span>
                  )}
                </p>
              </div>
              {isStaff && p.identity !== identity && (
                <button
                  className="row-hover-action shrink-0 opacity-0 transition group-hover:opacity-100"
                  onClick={() => setOpenMenu((cur) => (cur === p.identity ? null : p.identity))}
                >
                  More ▾
                </button>
              )}
              {openMenu === p.identity && isStaff && (
                <div className="absolute right-2 top-9 z-20 w-44 rounded-lg border border-slate-200 bg-white py-1 text-sm shadow-xl">
                  {[
                    { label: "Mute", run: () => act({ action: "mute_one", target: p.identity }) },
                    { label: "Ask to unmute", run: () => publish({ t: "prompt", promptId: `${Date.now()}-u`, type: "request_unmute", from: identity, name: "", target: p.identity }) },
                    { label: "Ask to turn on camera", run: () => publish({ t: "prompt", promptId: `${Date.now()}-c`, type: "request_camera", from: identity, name: "", target: p.identity }) },
                    p.identity !== identity && {
                      label: roomState.spotlight.includes(p.identity) ? "Remove spotlight" : "Spotlight",
                      run: () => toggleSpotlight(p.identity),
                    },
                    !pStaff && { label: "Make co-host", run: () => act({ action: "promote_subhost", target: p.identity }) },
                    {
                      label: shareOk.includes(p.identity) ? "Disallow screen share" : "Allow screen share",
                      run: () => act({ action: "allow_share", target: p.identity, payload: { allowed: !shareOk.includes(p.identity) } }),
                    },
                    {
                      label: guests.includes(p.identity) ? "Remove guest" : "Mark as guest",
                      run: () => act({ action: "set_guest", target: p.identity, payload: { guest: !guests.includes(p.identity) } }),
                    },
                    !pStaff && {
                      label: `Move to breakout ${breakoutN}`,
                      run: () =>
                        act({ action: "move_breakout", target: p.identity, payload: { targets: [p.identity], n: breakoutN } }),
                    },
                    !pStaff && { label: "Remove from class", run: () => act({ action: "kick", target: p.identity }), danger: true },
                  ]
                    .filter(Boolean)
                    .map((item: any) => (
                      <button
                        key={item.label}
                        className={`block w-full px-3 py-2 text-left hover:bg-slate-100 ${
                          item.danger ? "text-red-600" : "text-slate-700"
                        }`}
                        onClick={async () => {
                          setOpenMenu(null);
                          await item.run();
                        }}
                      >
                        {item.label}
                      </button>
                    ))}
                  {!pStaff && (
                    <div className="flex items-center gap-1 border-t border-slate-100 px-3 py-2 text-xs text-slate-500">
                      Breakout room:
                      <select
                        className="rounded border border-slate-200 px-1 py-0.5"
                        value={breakoutN}
                        onChange={(e) => setBreakoutN(Number(e.target.value))}
                      >
                        {[1, 2, 3, 4].map((n) => (
                          <option key={n} value={n}>
                            {n}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        {filtered.length === 0 && (
          <p className="px-3 py-6 text-center text-slate-400">No participants match.</p>
        )}
      </div>

      {isStaff && batchId && (
        <div className="border-t border-slate-200 p-3">
          <button className="btn-secondary w-full" onClick={invite}>
            {copied ? "Invite link copied ✓" : "Invite (copy link)"}
          </button>
        </div>
      )}
    </div>
  );
}
