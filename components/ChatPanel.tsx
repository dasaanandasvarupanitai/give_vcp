"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { ChatMsg } from "@/lib/types";
import { IconMessage, IconSend } from "./Icons";

/**
 * Calm warm-cream chat with TWO separated surfaces:
 *  - Public ("Everyone")
 *  - Private threads (student <-> staff only), badged Private.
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
  activeConv: string | null;
  onActiveConv: (key: string | null) => void;
  unread: Record<string, number>;
}) {
  const [text, setText] = useState("");
  const [newPeer, setNewPeer] = useState("");
  const listRef = useRef<HTMLDivElement>(null);

  const mine = useMemo(
    () => chat.filter((m) => !m.to || m.to === "*" || m.to === identity || m.from === identity),
    [chat, identity]
  );

  const convs = useMemo(() => {
    const map: Record<string, ChatMsg[]> = { "*": [] };
    for (const m of mine) {
      const key = !m.to || m.to === "*" ? "*" : m.from === identity ? m.to : m.from;
      (map[key] ||= []).push(m);
    }
    return map;
  }, [mine, identity]);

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

  const privateThreads = useMemo(() => {
    const keys = Object.keys(convs).filter((k) => k !== "*");
    const known = new Set(privateTargets.map((p) => p.identity));
    keys.sort(
      (a, b) => (convs[b][convs[b].length - 1]?.at || 0) - (convs[a][convs[a].length - 1]?.at || 0)
    );
    return keys.map((k) => ({ key: k, name: nameOf(k), known: known.has(k) }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [convs, privateTargets.map((p) => p.identity).join(",")]);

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
      <div
        key={m.id}
        className={`rounded-xl border p-2.5 ${
          isMine
            ? "border-[#E2D5BE] bg-[#F5EFE4]"
            : "border-[#EAE2D3] bg-white"
        }`}
      >
        <p className="mb-0.5 text-xs text-[#7A6E5D]">
          <span className="font-semibold text-[#2C241B]">{isMine ? "You" : m.name}</span>
          {!isPrivateThread && <span className="ml-1.5 text-[#9A8D7A]">· {timeOf(m.at)}</span>}
        </p>
        <p className="break-words text-sm text-[#2C241B]">{m.text}</p>
      </div>
    );
  };

  if (activeConv === null) {
    const publicUnread = unread["*"] || 0;
    return (
      <div className="flex h-full flex-col text-sm text-[#2C241B]">
        <div className="sidebar-body space-y-2 p-3">
          <button
            className={`w-full rounded-xl border p-3 text-left transition-colors ${
              publicUnread > 0
                ? "border-[#C9B79C] bg-[#F5EFE4]"
                : "border-[#EAE2D3] bg-white hover:bg-[#FAF6EE]"
            }`}
            onClick={() => onActiveConv("*")}
          >
            <div className="flex items-center gap-2">
              <IconMessage className="h-4 w-4 shrink-0 text-[#7A6E5D]" />
              <span className="flex-1 font-semibold text-[#2C241B]">Everyone</span>
              {publicUnread > 0 && (
                <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[#2C241B] px-1.5 text-xs font-bold text-[#FAF7F2]">
                  {publicUnread}
                </span>
              )}
            </div>
            <p className="mt-1 truncate text-xs text-[#7A6E5D]">Public class chat</p>
          </button>

          {privateThreads.length > 0 && (
            <>
              <p className="pt-2 text-xs font-semibold uppercase tracking-wide text-[#8A7D6B]">
                Private
              </p>
              {privateThreads.map((t) => {
                const msgs = convs[t.key];
                const last = msgs[msgs.length - 1];
                const n = unread[t.key] || 0;
                return (
                  <button
                    key={t.key}
                    className={`w-full rounded-xl border p-3 text-left transition-colors ${
                      n > 0
                        ? "border-[#C9B79C] bg-[#F5EFE4]"
                        : "border-[#EAE2D3] bg-white hover:bg-[#FAF6EE]"
                    }`}
                    onClick={() => onActiveConv(t.key)}
                  >
                    <div className="flex items-center gap-2">
                      <span className="truncate font-semibold text-[#2C241B]">{t.name}</span>
                      <span className="rounded-full bg-[#EFE6D5] border border-[#E2D5BE] px-1.5 py-0.5 text-[10px] font-semibold text-[#5C4830]">
                        PRIVATE
                      </span>
                      <span className="flex-1" />
                      {n > 0 && (
                        <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-[#2C241B] px-1.5 text-xs font-bold text-[#FAF7F2]">
                          {n}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 truncate text-xs text-[#7A6E5D]">
                      {last ? `${last.from === identity ? "You: " : ""}${last.text}` : ""}
                    </p>
                  </button>
                );
              })}
            </>
          )}

          {startable.length > 0 && (
            <div className="pt-2">
              <p className="mb-1 text-xs font-semibold uppercase tracking-wide text-[#8A7D6B]">
                Start a private chat
              </p>
              <select
                className="input py-1.5 text-xs"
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
            <p className="py-4 text-center text-xs text-[#8A7D6B]">No private chats available.</p>
          )}
        </div>
      </div>
    );
  }

  const isPublic = activeConv === "*";
  const msgs = convs[activeConv] || [];
  return (
    <div className="flex h-full flex-col text-sm text-[#2C241B]">
      <div className="flex items-center gap-2 border-b border-[#EAE2D3] bg-[#F8F3EA] px-3 py-2">
        <button
          className="rounded-lg px-2 py-1 text-xs font-semibold text-[#5C4E3C] hover:bg-[#EFE6D5]"
          onClick={() => onActiveConv(null)}
          title="Back to conversations"
        >
          ← Chats
        </button>
        <span className="truncate font-semibold text-[#2C241B]">
          {isPublic ? "Everyone" : nameOf(activeConv)}
        </span>
        {!isPublic && (
          <span className="rounded-full bg-[#EFE6D5] border border-[#E2D5BE] px-1.5 py-0.5 text-[10px] font-semibold text-[#5C4830]">
            PRIVATE
          </span>
        )}
      </div>
      <div ref={listRef} className="sidebar-body space-y-2 p-3">
        {msgs.map((m) => renderMessage(m, !isPublic))}
        {msgs.length === 0 && (
          <p className="py-6 text-center text-xs text-[#8A7D6B]">
            {isPublic ? "No messages yet." : `Say hello privately to ${nameOf(activeConv)}.`}
          </p>
        )}
      </div>
      <form onSubmit={send} className="border-t border-[#EAE2D3] bg-[#FFFDF9] p-3">
        <div className="flex gap-2">
          <input
            className="input py-2 text-sm"
            placeholder={isPublic ? "Type message here…" : `Private message to ${nameOf(activeConv)}…`}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="btn-primary px-3 rounded-xl" title="Send">
            <IconSend className="h-4 w-4" />
          </button>
        </div>
        {!isPublic && (
          <p className="mt-1.5 text-[11px] text-[#7A5E38]">
            Visible only to you and {nameOf(activeConv)} — never shown in Everyone.
          </p>
        )}
      </form>
    </div>
  );
}
