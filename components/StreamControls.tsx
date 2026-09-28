"use client";

import { useState } from "react";
import { api } from "@/lib/client-auth";

/** Brand marks (simple-icons style paths) — no emoji, currentColor inherits. */
function IconYoutube({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M23.5 6.19a3.02 3.02 0 0 0-2.12-2.14C19.5 3.55 12 3.55 12 3.55s-7.5 0-9.38.5A3.02 3.02 0 0 0 .5 6.19C0 8.07 0 12 0 12s0 3.93.5 5.81a3.02 3.02 0 0 0 2.12 2.14c1.88.5 9.38.5 9.38.5s7.5 0 9.38-.5a3.02 3.02 0 0 0 2.12-2.14C24 15.93 24 12 24 12s0-3.93-.5-5.81zM9.55 15.57V8.43L15.82 12l-6.27 3.57z" />
    </svg>
  );
}
function IconFacebook({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" className={className} aria-hidden>
      <path d="M24 12.07C24 5.4 18.63 0 12 0S0 5.4 0 12.07C0 18.1 4.39 23.09 10.13 24v-8.44H7.08v-3.49h3.05V9.41c0-3.02 1.79-4.7 4.53-4.7 1.31 0 2.68.24 2.68.24v2.97h-1.51c-1.49 0-1.96.93-1.96 1.89v2.26h3.33l-.53 3.49h-2.8V24C19.61 23.09 24 18.1 24 12.07z" />
    </svg>
  );
}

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
      setMsg("On air — the platform is receiving the class feed.");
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
          className="btn-primary flex flex-1 items-center justify-center gap-1.5 py-1.5 text-xs"
          disabled={busy}
          onClick={() => go({ platform: "youtube" })}
        >
          <IconYoutube className="h-3.5 w-3.5" />
          YouTube
        </button>
        <button
          className="btn-primary flex flex-1 items-center justify-center gap-1.5 py-1.5 text-xs"
          disabled={busy}
          onClick={() => go({ platform: "facebook" })}
        >
          <IconFacebook className="h-3.5 w-3.5" />
          Facebook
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
