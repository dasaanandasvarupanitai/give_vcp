"use client";

import { useState } from "react";
import { api } from "@/lib/client-auth";

/**
 * One-click live streaming for the HOST only — lives inside the Host tools
 * menu. Platform ingest URLs (incl. stream keys) live server-side in .env;
 * the host clicks YouTube/Facebook and the egress pushes the class feed.
 */
export default function StreamControls({
  identity,
  hostEmail,
  streaming,
}: {
  identity: string;
  hostEmail: string;
  streaming: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [customUrl, setCustomUrl] = useState("");
  const isHost = identity === hostEmail;
  if (!isHost) return null;

  const go = async (payload: Record<string, unknown>) => {
    setBusy(true);
    setMsg("");
    const res = await api("/api/controls", { body: { action: "go_live", payload } });
    setBusy(false);
    if (res.ok) {
      setCustomUrl("");
      setMsg("On air 🎉 The platform is receiving the class feed.");
    } else {
      setMsg(res.data?.detail || res.data?.error || `Start failed (${res.status})`);
    }
  };

  const stop = async () => {
    setBusy(true);
    const res = await api("/api/controls", { body: { action: "stop_live" } });
    setBusy(false);
    setMsg(res.ok ? "Stream stopped." : `Stop failed: ${res.data?.error || res.status}`);
  };

  if (streaming) {
    return (
      <div className="px-3 py-2">
        <p className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-red-600">
          <span className="h-2 w-2 animate-pulse rounded-full bg-red-500" /> Live on air
        </p>
        <button className="btn-danger w-full py-1.5 text-xs" disabled={busy} onClick={stop}>
          {busy ? "Stopping…" : "Stop streaming"}
        </button>
        {msg && <p className="mt-1 text-[11px] text-slate-500">{msg}</p>}
      </div>
    );
  }

  return (
    <div className="px-3 py-2">
      <p className="mb-1.5 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
        Go live
      </p>
      <div className="flex gap-1.5">
        <button
          className="btn-primary flex-1 py-1.5 text-xs"
          disabled={busy}
          onClick={() => go({ platform: "youtube" })}
        >
          ▶ YouTube
        </button>
        <button
          className="btn-primary flex-1 py-1.5 text-xs"
          disabled={busy}
          onClick={() => go({ platform: "facebook" })}
        >
          ▶ Facebook
        </button>
      </div>
      <details className="mt-1">
        <summary className="cursor-pointer text-[11px] text-slate-400">Other platform (paste RTMP)…</summary>
        <input
          className="input mt-1 py-1.5 text-xs"
          type="password"
          autoComplete="off"
          placeholder="rtmp://… ingest URL + stream key"
          value={customUrl}
          onChange={(e) => setCustomUrl(e.target.value)}
        />
        <button
          className="btn-secondary mt-1 w-full py-1.5 text-xs"
          disabled={busy || !/^rtmps?:\/\//i.test(customUrl.trim())}
          onClick={() => go({ platform: "custom", url: customUrl.trim() })}
        >
          Go live (custom)
        </button>
      </details>
      {msg && <p className="mt-1 text-[11px] leading-snug text-slate-500">{msg}</p>}
    </div>
  );
}
