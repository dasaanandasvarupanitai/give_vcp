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
  const [ended, setEnded] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // The SERVER decides entry: session cookie + liveness + readmission gate.
      const res = await api(`/api/room-session?room=${encodeURIComponent(room)}`, { method: "GET" });
      if (cancelled) return;
      const d = res.data as Record<string, unknown> | null;
      if (d?.status === "class_ended") {
        setEnded(true);
        setChecked(true);
        return;
      }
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
        return;
      }

      // FALLBACK 1: admitted guests/readmits.
      const e = await api("/api/waiting-room/enter", { body: { room } });
      if (cancelled) return;
      if (e.data?.error === "class_ended") {
        setEnded(true);
        setChecked(true);
        return;
      }
      if (e.ok && e.data && typeof e.data.token === "string") {
        setAuth({
          ...(e.data as RoomAuth),
          identity: ((e.data as Record<string, unknown>).identity as string) || "",
        });
        setChecked(true);
        return;
      }

      // FALLBACK 2: roster people — /api/token checks liveness + readmission.
      const t = await api("/api/token", { body: { room, batchId } });
      if (cancelled) return;
      if (t.data?.error === "class_ended" || t.data?.error === "no_live_class") {
        setEnded(true);
        setChecked(true);
        return;
      }
      if (t.ok && t.data && typeof t.data.token === "string") {
        setAuth({
          ...(t.data as RoomAuth),
          identity: ((t.data as Record<string, unknown>).identity as string) || "",
        });
        setChecked(true);
      } else {
        const qs = new URLSearchParams({ room });
        if (batchId) qs.set("batch", batchId);
        router.replace(`/join?${qs.toString()}`);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [room, batchId, router]);

  // Back/forward cache or history restore must NEVER resurrect an ended meeting.
  useEffect(() => {
    const checkLiveOrReload = async () => {
      try {
        const r = await fetch(`/api/room/live?room=${encodeURIComponent(room)}`, {
          cache: "no-store",
        });
        const j = (await r.json().catch(() => null)) as { live?: boolean | null } | null;
        if (j && j.live === false) {
          setAuth(null);
          setEnded(true);
          setChecked(true);
        }
      } catch {
        /* ignore transient */
      }
    };
    const onPageShow = (e: PageTransitionEvent) => {
      const nav = performance.getEntriesByType("navigation")[0] as
        | PerformanceNavigationTiming
        | undefined;
      if (e.persisted || nav?.type === "back_forward") {
        window.location.reload();
      } else {
        void checkLiveOrReload();
      }
    };
    const onPopState = () => {
      void checkLiveOrReload();
    };
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("popstate", onPopState);
    };
  }, [room]);

  if (ended) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] p-6">
        <div className="card w-full max-w-md space-y-4 text-center">
          <img
            src="/logo.png"
            alt="Gauravani Institute"
            className="mx-auto h-16 w-16 rounded-2xl border border-[#EAE2D3] object-cover shadow-sm"
          />
          <h1 className="text-xl font-bold text-[#2C241B]">Hare Krishna</h1>
          <p className="text-sm font-medium text-[#6E5A40]">Please accept our respectful pranam.</p>
          <p className="text-xs text-[#8A7D6B]">All glories to Srila Prabhupada.</p>
          <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-800">
            Thank you for joining the class. The class has ended — you can close this page now.
          </div>
        </div>
      </div>
    );
  }

  if (!checked || !auth) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] text-[#5C4E3C]">
        <div className="flex flex-col items-center gap-3">
          <div className="h-8 w-8 animate-spin rounded-full border-2 border-[#E2D5BE] border-t-[#2C241B]" />
          <p className="text-sm font-medium tracking-wide text-[#5C4E3C]">Connecting to class…</p>
        </div>
      </div>
    );
  }

  return <VideoRoom auth={auth} room={room} batchId={batchId} />;
}
