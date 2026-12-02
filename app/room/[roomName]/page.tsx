"use client";

import { useEffect, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import VideoRoom, { type RoomAuth } from "@/components/VideoRoom";
import { api } from "@/lib/client-auth";

export default function RoomPage() {
  const params = useParams<{ roomName: string }>();
  const search = useSearchParams();
  const router = useRouter();
  const room = decodeURIComponent(params.roomName);
  const batchId = search.get("batch") || "";
  const [auth, setAuth] = useState<RoomAuth | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // The SERVER decides entry: session cookie + readmission gate.
      // method GET is required — api() defaults to POST, this route is GET-only.
      const res = await api(`/api/room-session?room=${encodeURIComponent(room)}`, { method: "GET" });
      console.log(`[room] session gate -> ${res.status}`);
      if (cancelled) return;
      const d = res.data as Record<string, unknown> | null;
      if (res.ok && d && typeof d.token === "string" && d.token) {
        setAuth({
          token: d.token as string,
          url: (d.url as string) || "",
          role: ((d.role as string) as RoomAuth["role"]) || "student",
          identity: (d.identity as string) || "",
          batchName: (d.batchName as string) || "",
          classCode: (d.classCode as string) || "",
          canShare: d.canShare as boolean | undefined,
          startMuted: d.startMuted as boolean | undefined,
          hostEmail: (d.hostEmail as string) || "",
          subhosts: (d.subhosts as string[]) || [],
          guests: (d.guests as string[]) || [],
          shareOk: (d.shareOk as string[]) || [],
          spotlight: (d.spotlight as string[]) || [],
          recordingActive: d.recordingActive as boolean | undefined,
          flags: d.flags as RoomAuth["flags"],
        });
        setChecked(true);
      } else {
        // FALLBACK 1: admitted guests/readmits — the host's Admit IS the
        // credential. /api/token can never pass them (not on the roster).
        const e = await api("/api/waiting-room/enter", { body: { room } });
        console.log(`[room] enter gate -> ${e.status}`);
        if (cancelled) return;
        if (e.ok && e.data && typeof e.data.token === "string") {
          setAuth({ ...(e.data as RoomAuth), identity: ((e.data as Record<string, unknown>).identity as string) || "" });
          setChecked(true);
          return;
        }
        // FALLBACK 2: roster people — that route IS a server gate (open
        // readmission ticket = 403, never enters). No ungated path.
        const t = await api("/api/token", { body: { room, batchId } });
        console.log(`[room] token gate -> ${t.status}`);
        if (cancelled) return;
        if (t.ok && t.data && typeof t.data.token === "string") {
          console.log("[room] entered via token gate");
          setAuth({ ...(t.data as RoomAuth), identity: ((t.data as Record<string, unknown>).identity as string) || "" });
          setChecked(true);
        } else {
          router.replace(`/join?room=${encodeURIComponent(room)}&batch=${encodeURIComponent(batchId)}`);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [room, batchId, router]);

  // Back/forward cache must never resurrect a half-dead class page.
  useEffect(() => {
    const onPageShow = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.reload();
    };
    window.addEventListener("pageshow", onPageShow);
    return () => window.removeEventListener("pageshow", onPageShow);
  }, []);

  if (!checked || !auth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-black text-zinc-400">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-zinc-700 border-t-emerald-500" />
          <p className="text-sm font-medium tracking-wide text-zinc-300">Connecting to meeting…</p>
        </div>
      </div>
    );
  }

  return (
    <VideoRoom auth={auth} room={room} batchId={batchId} />
  );
}
