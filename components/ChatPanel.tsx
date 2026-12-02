"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatMsg } from "@/lib/types";
import { IconMessage } from "./Icons";

/**
 * Chat with TWO separated surfaces:
 *  - Public ("Everyone") renders exactly like the classic chat stream.
 *  - Private messages NEVER mix into public: each person gets their own
 *    conversation thread, clearly badged Private, opened from the
 *    conversation list.
 * Unread notification dots are driven by the parent (which owns unread
 * state so it survives the panel being closed): `unread[convKey]` renders
 * as an orange count bubble on the list row.
 */
export default function ChatPanel({
  chat,
  identity,
  participants,
  staffIds,
  isStaff,
  onSend,
  activeConv,
  onActiveConv,
  unread,
}: {
  chat: ChatMsg[];
  identity: string;
  participants: { identity: string; name?: string }[];
  staffIds: string[];
  isStaff: boolean;
  onSend: (text: string, to: string) => void;
  /** "*" = Everyone stream; a participant identity = that private thread; null = list view. */
  activeConv: string | null;
  onActiveConv: (key: string | null) => void;
  unread: Record<string, number>;
}) {
  const [text, setText] = useState("");
  const [newPeer, setNewPeer] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  // A private message is visible only to its sender and its recipient.
  const mine = useMemo(
    () => chat.filter((m) => !m.to || m.to === "*" || m.to === identity || m.from === identity),
    [chat, identity]
  );

  // Group into conversations. Private key = the OTHER party's identity.
  const convs = useMemo(() => {
    const map: Record<string, ChatMsg[]> = { "*": [] };
    for (const m of mine) {
      const key = !m.to || m.to === "*" ? "*" : m.from === identity ? m.to : m.from;
      (map[key] ||= []).push(m);
    }
    return map;
  }, [mine, identity]);

  // Regular users can only open a private thread with staff; staff with anyone.
  const privateTargets = useMemo(
    () =>
      (isStaff ? participants : participants.filter((p) => staffIds.includes(p.identity))).filter(
        (p) => p.identity !== identity
      ),
    [isStaff, participants, staffIds, identity]
  );

  const nameOf = (id: string) =>
    id === identity ? "You" : participants.find((p) => p.identity === id)?.name || id;

  const timeOf = (ts: number) =>
    new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });

  // Threads that exist (have messages), newest activity first.
  const privateThreads = useMemo(() => {
    const keys = Object.keys(convs).filter((k) => k !== "*");
    const known = new Set(privateTargets.map((p) => p.identity));
    // Keep threads whose partner left the room — history stays readable.
    keys.sort(
      (a, b) => (convs[b][convs[b].length - 1]?.at || 0) - (convs[a][convs[a].length - 1]?.at || 0)
    );
    return keys.map((k) => ({ key: k, name: nameOf(k), known: known.has(k) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convs, privateTargets.map((p) => p.identity).join(",")]);

  // People you may start a NEW private chat with (no messages yet).
  const startable = privateTargets.filter((p) => !convs[p.identity]);

  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [mine.length, activeConv]);

  const send = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || activeConv === null) return;
    const t = text;
    const target = activeConv === "*" ? "*" : activeConv;
    setText("");
    onSend(t, target);
  };

  const renderMessage = (m: ChatMsg, isPrivateThread: boolean) => {
    const isMine = m.from === identity;
    return (
      <div key={m.id} className="rounded-lg bg-zinc-900/60 p-2 border border-zinc-800/60">
        <p className="mb-0.5 text-xs text-zinc-400">
          <span className="font-semibold text-zinc-200">{isMine ? "You" : m.name}</span>
          {!isPrivateThread && <span className="ml-1 text-zinc-500">· {timeOf(m.at)}</span>}
        </p>
        <p className="break-words text-zinc-100">{m.text}</p>
      </div>
    );
  };

  // ---------- LIST VIEW ----------
  if (activeConv === null) {
    const publicUnread = unread["*"] || 0;
    return (
      <div className="flex h-full flex-col text-sm text-zinc-200">
        <div className="sidebar-body space-y-2 p-3">
          <button
            className={`w-full rounded-xl border p-3 text-left transition-colors ${
              publicUnread > 0 ? "border-orange-500/80 bg-orange-950/20" : "border-zinc-800 bg-[#18181d] hover:bg-zinc-800/60"
            }`}
            onClick={() => onActiveConv("*")}
          >
            <div className="flex items-center gap-2">
              <IconMessage className="h-4 w-4 shrink-0 text-zinc-400" />
              <span className="flex-1 font-semibold text-white">Everyone</span>
              {publicUnread > 0 && (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-xs font-bold text-white">
                  {publicUnread}
                </span>
              )}
            </div>
            <p className="mt-1 truncate text-xs text-zinc-400">Public class chat</p>
          </button>

          {privateThreads.length > 0 && (
            <>
              <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-zinc-500">Private</p>
              {privateThreads.map((t) => {
                const msgs = convs[t.key];
                const last = msgs[msgs.length - 1];
                const n = unread[t.key] || 0;
                return (
                  <button
                    key={t.key}
                    className={`w-full rounded-xl border p-3 text-left transition-colors ${
                      n > 0 ? "border-orange-500/80 bg-orange-950/20" : "border-zinc-800 bg-[#18181d] hover:bg-zinc-800/60"
                    }`}
                    onClick={() => onActiveConv(t.key)}
                  >
                    <div className="flex items-center gap-2">
                      <span className="truncate font-semibold text-white">{t.name}</span>
                      <span className="rounded-full bg-orange-500/20 border border-orange-500/30 px-1.5 py-0.5 text-[10px] font-bold text-orange-400">
                        PRIVATE
                      </span>
                      <span className="flex-1" />
                      {n > 0 && (
                        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-red-600 px-1.5 text-xs font-bold text-white">
                          {n}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 truncate text-xs text-zinc-400">
                      {last ? `${last.from === identity ? "You: " : ""}${last.text}` : ""}
                    </p>
                  </button>
                );
              })}
            </>
          )}

          {startable.length > 0 && (
            <div className="pt-2">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-zinc-500">
                Start a private chat
              </p>
              <select
                className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-2 py-1.5 text-xs text-white"
                value={newPeer}
                onChange={(e) => {
                  const v = e.target.value;
                  if (v) {
                    setNewPeer("");
                    onActiveConv(v);
                  }
                }}
              >
                <option value="">Choose person…</option>
                {startable.map((p) => (
                  <option key={p.identity} value={p.identity}>
                    {p.name || p.identity}
                  </option>
                ))}
              </select>
            </div>
          )}

          {privateThreads.length === 0 && startable.length === 0 && (
            <p className="py-4 text-center text-xs text-zinc-500">
              No private chats available.
            </p>
          )}
        </div>
      </div>
    );
  }

  // ---------- THREAD VIEW ----------
  const isPublic = activeConv === "*";
  const msgs = convs[activeConv] || [];
  return (
    <div className="flex h-full flex-col text-sm text-zinc-200">
      <div className="flex items-center gap-2 border-b border-zinc-800 bg-[#0e0e11] px-3 py-2">
        <button
          className="rounded-lg px-2 py-1 text-xs font-semibold text-zinc-300 hover:bg-zinc-800"
          onClick={() => onActiveConv(null)}
          title="Back to conversations"
        >
          ← Chats
        </button>
        <span className="truncate font-semibold text-white">
          {isPublic ? "Everyone" : nameOf(activeConv)}
        </span>
        {!isPublic && (
          <span className="rounded-full bg-orange-500/20 border border-orange-500/30 px-1.5 py-0.5 text-[10px] font-bold text-orange-400">
            PRIVATE
          </span>
        )}
      </div>
      <div ref={listRef} className="sidebar-body space-y-2 p-3">
        {msgs.map((m) => renderMessage(m, !isPublic))}
        {msgs.length === 0 && (
          <p className="py-6 text-center text-zinc-500">
            {isPublic ? "No messages yet." : `No messages yet — say hello privately to ${nameOf(activeConv)}.`}
          </p>
        )}
      </div>
      <form onSubmit={send} className="border-t border-zinc-800 bg-[#0e0e11] p-3">
        <div className="flex gap-2">
          <input
            className="w-full rounded-lg border border-zinc-700 bg-zinc-900 px-3 py-2 text-sm text-white placeholder:text-zinc-500 outline-none focus:border-orange-500"
            placeholder={isPublic ? "Type message here…" : `Private message to ${nameOf(activeConv)}…`}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="btn-primary px-3 rounded-lg" title="Send">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
              <path d="m22 2-7 20-4-9-9-4Z" />
              <path d="M22 2 11 13" />
            </svg>
          </button>
        </div>
        {!isPublic && (
          <p className="mt-1.5 text-[11px] text-orange-400">
            Visible only to you and {nameOf(activeConv)} — never shown in Everyone.
          </p>
        )}
      </form>
    </div>
  );
}
