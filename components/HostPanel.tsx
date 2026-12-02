"use client";

import { useState } from "react";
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
 * Calm warm-cream side panels:
 *  - "participants": search, roster with status icons, host/co-host tags,
 *    per-row "More ▾" actions, Invite link.
 *  - "waiting": waiting-room monitor via SSE push.
 */
export default function HostPanel({
  room,
  identity,
  mode,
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
    const guestList = waitingItems.filter((w) => w.type === "guest");
    const row = (w: WaitingItem, subtitle: string) => (
      <div
        key={w.id}
        className="flex items-center justify-between gap-2 border-b border-[#F1EADE] px-3 py-2.5 hover:bg-[#FAF6EE]"
      >
        <div className="min-w-0">
          <p className="truncate font-medium text-[#2C241B]">{w.name}</p>
          <p className="text-xs text-[#7A6E5D]">{subtitle}</p>
        </div>
        <span className="flex shrink-0 gap-1.5">
          <button
            className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-emerald-700"
            onClick={() => onWaitingAct("admit", w.id)}
          >
            Admit
          </button>
          <button
            className="rounded-lg border border-[#E2D6C3] bg-white px-3 py-1.5 text-xs font-medium text-[#5C4E3C] transition hover:bg-[#F5EFE4]"
            onClick={() => onWaitingAct("deny", w.id)}
          >
            Deny
          </button>
        </span>
      </div>
    );
    return (
      <div className="flex flex-col text-sm text-[#2C241B]">
        {students.length > 0 && (
          <>
            <p className="px-3 pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-[#7A6E5D]">
              Students — readmission ({students.length})
            </p>
            {students.map((w) =>
              row(w, w.reason === "host_removed" ? "Removed by host — asked to return" : "Kicked — camera was off")
            )}
          </>
        )}
        {guestList.length > 0 && (
          <>
            <p className="px-3 pt-3 pb-1 text-xs font-semibold uppercase tracking-wide text-[#7A6E5D]">
              Guests — listeners ({guestList.length})
            </p>
            {guestList.map((w) => row(w, "Not on this batch's roster"))}
          </>
        )}
        {waitingItems.length === 0 && (
          <p className="px-3 py-8 text-center text-xs text-[#8A7D6B]">Nobody is waiting.</p>
        )}
      </div>
    );
  }

  const filtered = participants.filter((p) =>
    (p.name || p.identity).toLowerCase().includes(search.trim().toLowerCase())
  );

  const invite = async () => {
    const url = `${window.location.origin}/join?room=${encodeURIComponent(room)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt("Copy the meeting link:", url);
    }
  };

  return (
    <div className="flex h-full flex-col text-sm text-[#2C241B]">
      {isStaff && (
        <div className="border-b border-[#EAE2D3] p-3 pb-2.5">
          <div className="relative">
            <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9C8F7D]" />
            <input
              className="input py-1.5 pl-8 pr-2 text-xs"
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
              className="group relative flex items-center gap-2.5 border-b border-[#F1EADE] px-3 py-2.5 transition hover:bg-[#FAF6EE]"
            >
              <span className="w-4 shrink-0 text-center" title={p.isMicrophoneEnabled ? "Mic on" : "Muted"}>
                {p.isMicrophoneEnabled ? (
                  <IconMic className="mx-auto h-3.5 w-3.5 text-emerald-600" />
                ) : (
                  <IconMicOff className="mx-auto h-3.5 w-3.5 text-red-500" />
                )}
              </span>
              <span className="w-4 shrink-0 text-center" title={p.isCameraEnabled ? "Camera on" : "Camera off"}>
                {p.isCameraEnabled ? (
                  <IconVideo className="mx-auto h-3.5 w-3.5 text-[#4A3F33]" />
                ) : (
                  <IconVideoOff className="mx-auto h-3.5 w-3.5 text-red-500" />
                )}
              </span>
              {roomState.spotlight.includes(p.identity) && (
                <IconStar className="h-3.5 w-3.5 shrink-0 text-[#7A5E38]" />
              )}
              {hands[p.identity] && (
                <IconHand className="h-3.5 w-3.5 shrink-0 text-[#7A5E38]" title="Hand raised" />
              )}
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium text-[#2C241B]">
                  {p.name || p.identity}
                  {p.identity === identity && <span className="font-normal text-[#8A7D6B]"> (You)</span>}
                  {p.identity === roomState.hostEmail && (
                    <span className="ml-1.5 rounded-full bg-[#EFE6D5] border border-[#DFD2BC] px-1.5 py-0.5 text-[10px] font-semibold text-[#5C4830]">
                      Host
                    </span>
                  )}
                  {isCo && (
                    <span className="ml-1.5 rounded-full bg-[#EFE6D5] border border-[#DFD2BC] px-1.5 py-0.5 text-[10px] font-semibold text-[#5C4830]">
                      Co-host
                    </span>
                  )}
                  {guests.includes(p.identity) && (
                    <span className="ml-1.5 rounded-full bg-[#F5EFE4] border border-[#E2D6C3] px-1.5 py-0.5 text-[10px] text-[#6E6252]">
                      Guest
                    </span>
                  )}
                  {shareOk.includes(p.identity) && (
                    <span className="ml-1.5 rounded-full bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] text-emerald-700">
                      can share
                    </span>
                  )}
                </p>
              </div>
              {isStaff && p.identity !== identity && (
                <button
                  className="shrink-0 rounded-lg border border-[#E2D6C3] bg-white px-2 py-0.5 text-xs font-medium text-[#4A3F33] transition hover:bg-[#F3ECE0]"
                  onClick={() => setOpenMenu((cur) => (cur === p.identity ? null : p.identity))}
                >
                  More ▾
                </button>
              )}
              {openMenu === p.identity && isStaff && (
                <div className="absolute right-2 top-9 z-20 w-48 rounded-xl border border-[#EAE2D3] bg-[#FFFDF9] py-1 text-xs text-[#2C241B] shadow-xl">
                  {[
                    { label: "Mute", run: () => act({ action: "mute_one", target: p.identity }) },
                    {
                      label: "Ask to unmute",
                      run: () => act({ action: "request_unmute", target: p.identity }),
                    },
                    {
                      label: "Ask to turn on camera",
                      run: () =>
                        publish({
                          t: "prompt",
                          promptId: `${Date.now()}-c`,
                          type: "request_camera",
                          from: identity,
                          name: "",
                          target: p.identity,
                        }),
                    },
                    p.identity !== identity && {
                      label: roomState.spotlight.includes(p.identity) ? "Remove spotlight" : "Spotlight",
                      run: () => toggleSpotlight(p.identity),
                    },
                    !pStaff && { label: "Make co-host", run: () => act({ action: "promote_subhost", target: p.identity }) },
                    {
                      label: shareOk.includes(p.identity) ? "Disallow screen share" : "Allow screen share",
                      run: () =>
                        act({
                          action: "allow_share",
                          target: p.identity,
                          payload: { allowed: !shareOk.includes(p.identity) },
                        }),
                    },
                    {
                      label: guests.includes(p.identity) ? "Remove guest" : "Mark as guest",
                      run: () =>
                        act({
                          action: "set_guest",
                          target: p.identity,
                          payload: { guest: !guests.includes(p.identity) },
                        }),
                    },
                    !pStaff && {
                      label: `Move to breakout ${breakoutN}`,
                      run: () =>
                        act({
                          action: "move_breakout",
                          target: p.identity,
                          payload: { targets: [p.identity], n: breakoutN },
                        }),
                    },
                    !pStaff && {
                      label: "Remove from class",
                      run: () => act({ action: "kick", target: p.identity }),
                      danger: true,
                    },
                  ]
                    .filter(Boolean)
                    .map((item: any) => (
                      <button
                        key={item.label}
                        className={`block w-full px-3 py-1.5 text-left transition hover:bg-[#F5EFE4] ${
                          item.danger ? "text-red-600 hover:bg-red-50" : "text-[#2C241B]"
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
                    <div className="flex items-center gap-1 border-t border-[#EAE2D3] px-3 py-1.5 text-xs text-[#7A6E5D]">
                      Breakout room:
                      <select
                        className="rounded border border-[#E2D6C3] bg-white px-1 py-0.5 text-[#2C241B]"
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
          <p className="px-3 py-6 text-center text-xs text-[#8A7D6B]">No participants match.</p>
        )}
      </div>

      {isStaff && (
        <div className="border-t border-[#EAE2D3] p-3">
          <button
            className="btn-secondary w-full py-2 text-xs font-semibold"
            onClick={invite}
          >
            {copied ? "Meeting link copied ✓" : "Copy meeting link"}
          </button>
        </div>
      )}
    </div>
  );
}
