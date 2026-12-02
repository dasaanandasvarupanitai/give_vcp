"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ClientOnly from "@/components/ClientOnly";
import DashboardShell from "@/components/DashboardShell";
import { useRouter } from "next/navigation";
import {
  api,
  idToken,
  signInWithGoogle,
  signOutUser,
  useFirebaseUser,
} from "@/lib/client-auth";
import {
  IconCheck,
  IconCopy,
  IconDownload,
  IconFolder,
  IconLogOut,
  IconMic,
  IconSearch,
  IconTrash,
  IconUsers,
  IconVideo,
} from "@/components/Icons";

interface Batch {
  batchId: string;
  name?: string;
  classCode?: string;
  currentRoom?: string;
  studentCount?: number;
}
interface LiveRoom {
  roomName: string;
  batchId?: string;
}
interface Recording {
  name: string;
  size: number;
  modified: number;
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((w) => w[0]!.toUpperCase())
    .join("") || "?";

const formatBytes = (bytes: number) => {
  if (!bytes) return "0 MB";
  const mb = bytes / 1024 / 1024;
  if (mb >= 1024) return `${(mb / 1024).toFixed(2)} GB`;
  return `${mb.toFixed(1)} MB`;
};

function AdminHomeInner() {
  const { user, loading } = useFirebaseUser();
  const router = useRouter();
  const [isHost, setIsHost] = useState<boolean | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [liveRooms, setLiveRooms] = useState<LiveRoom[]>([]);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [copiedId, setCopiedId] = useState("");
  const [msg, setMsg] = useState("");
  const [authError, setAuthError] = useState("");
  const [recordings, setRecordings] = useState<Recording[]>([]);
  const [starting, setStarting] = useState("");
  const [query, setQuery] = useState("");

  // Latest recordings for the cache write WITHOUT putting them in loadAll's
  // deps — a state-dependent loadAll + an effect on loadAll = infinite
  // request flood (the ERR_INSUFFICIENT_RESOURCES bug).
  const recordingsRef = useRef<Recording[]>([]);
  recordingsRef.current = recordings;

  const loadAll = useCallback(async () => {
    try {
      // Instant paint from the session cache; freshen in the background.
      const cached = sessionStorage.getItem("admin_cache_v1");
      if (cached) {
        try {
          const c = JSON.parse(cached);
          if (Date.now() - c.at < 60_000) {
            setBatches(c.batches || []);
            setLiveRooms(c.liveRooms || []);
            setRecordings(c.recordings || []);
          }
        } catch {}
      }
      const res = await api("/api/admin", { method: "GET" });
      if (res.status === 403) {
        setIsHost(false);
        return;
      }
      setIsHost(true);
      if (res.ok) {
        setBatches(res.data.batches || []);
        setLiveRooms(res.data.liveRooms || []);
        setMsg("");
        sessionStorage.setItem(
          "admin_cache_v1",
          JSON.stringify({
            at: Date.now(),
            batches: res.data.batches || [],
            liveRooms: res.data.liveRooms || [],
            recordings: recordingsRef.current,
          })
        );
      } else {
        setBatches([]);
        setMsg(
          `Could not load batches (HTTP ${res.status}${res.status === 0 ? " — network" : ""}: ${res.data?.error || "unknown"}).`
        );
      }
      const rec = await api("/api/recordings", { method: "GET" });
      if (rec.ok) setRecordings(rec.data.recordings || []);
    } catch (err: unknown) {
      setMsg(`Load failed: ${(err as Error)?.message || "unknown error"}`);
    }
  }, []);

  useEffect(() => {
    if (loading || !user) return;
    loadAll();
  }, [loading, user, loadAll]);

  // Returning to this tab (e.g. after teaching) must show the current state —
  // the server refreshes its snapshot on class start/end; this just re-reads it.
  useEffect(() => {
    if (loading || !user) return;
    const onVis = () => {
      if (document.visibilityState === "visible") loadAll();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, [loading, user, loadAll]);

  const enterAsHost = async (room: string, batchId: string) => {
    const res = await api("/api/token", { body: { room, batchId } });
    if (res.status === 409) {
      setMsg(res.data.detail || "Already live on another device.");
      return;
    }
    if (res.ok) {
      router.push(`/room/${encodeURIComponent(room)}?batch=${encodeURIComponent(batchId)}&authtoken=1`);
    } else {
      setMsg(`Could not enter room (HTTP ${res.status}: ${res.data?.error || "unknown"}).`);
    }
  };

  const copyInviteLink = async (roomName: string) => {
    const origin = window.location.origin;
    const url = `${origin}/join?room=${encodeURIComponent(roomName)}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(roomName);
      setTimeout(() => setCopiedId((cur) => (cur === roomName ? "" : cur)), 2000);
    } catch {
      window.prompt("Copy meeting link:", url);
    }
  };

  const startClass = async (batchId: string) => {
    setStarting(batchId);
    const res = await api("/api/room/create", { body: { batchId } });
    setStarting("");
    if (res.ok) {
      const roomName = res.data.roomName as string;
      const freshUrl = `${window.location.origin}/join?room=${encodeURIComponent(roomName)}`;
      setLinks((l) => ({ ...l, [batchId]: freshUrl }));
      try {
        await navigator.clipboard.writeText(freshUrl);
        sessionStorage.setItem("pc_link_copied", roomName);
      } catch {
        /* clipboard optional if browser blocks async copy */
      }
      // Take the host straight into the class — no second click.
      await enterAsHost(roomName, batchId);
      loadAll();
    } else {
      setMsg(`Could not start the class (HTTP ${res.status}: ${res.data?.error || "unknown"}).`);
    }
  };

  const handleGoogleLogin = async () => {
    setAuthError("");
    try {
      await signInWithGoogle();
    } catch (err: unknown) {
      const code = (err as { code?: string })?.code || "";
      setAuthError(
        code === "auth/popup-blocked"
          ? "Popup was blocked by your browser. Please allow popups and try again."
          : code === "auth/unauthorized-domain"
            ? "This domain is not authorized in Firebase Auth. Open the app via http://localhost:3000/admin."
            : "Google sign-in failed. Please try again."
      );
    }
  };

  const batchNameById = useMemo(() => {
    const m = new Map<string, string>();
    batches.forEach((b) => m.set(b.batchId, b.name || b.batchId));
    return m;
  }, [batches]);

  const liveBatchIds = useMemo(() => new Set(liveRooms.map((r) => r.batchId)), [liveRooms]);
  const filteredBatches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return batches;
    return batches.filter(
      (b) =>
        (b.name || b.batchId).toLowerCase().includes(q) ||
        (b.classCode || "").toLowerCase().includes(q)
    );
  }, [batches, query]);

  const totalBytes = useMemo(
    () => recordings.reduce((acc, r) => acc + r.size, 0),
    [recordings]
  );

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] text-sm text-[#7A6E5D]">
        Loading workspace…
      </div>
    );
  }

  if (!user) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] px-4">
        <div className="w-full max-w-sm rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] p-8 text-center shadow-sm">
          <img
            src="/logo.png"
            alt="Gauravani Institute"
            className="mx-auto h-14 w-14 rounded-2xl border border-[#EAE2D3] object-cover shadow-sm"
          />
          <h1 className="mt-4 text-lg font-semibold text-[#2C241B]">Gauravani Institute</h1>
          <p className="mt-1 text-sm text-[#7A6E5D]">
            Sign in with your teacher account to open the dashboard.
          </p>
          <button
            type="button"
            className="btn-primary mt-6 w-full py-2.5"
            onClick={handleGoogleLogin}
          >
            Continue with Google
          </button>
          {authError && (
            <p className="mt-3 rounded-xl border border-red-200 bg-red-50 px-3 py-2 text-xs text-red-700">
              {authError}
            </p>
          )}
        </div>
      </div>
    );
  }

  if (isHost === false) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] px-4">
        <div className="w-full max-w-sm rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] p-8 text-center shadow-sm">
          <h1 className="text-lg font-semibold text-[#2C241B]">Not a host account</h1>
          <p className="mt-1.5 text-sm text-[#7A6E5D]">
            This console is restricted to portal teachers. You are signed in as{" "}
            <span className="font-medium text-[#2C241B]">{user.email}</span>.
          </p>
          <button
            type="button"
            onClick={() => signOutUser()}
            className="btn-secondary mt-5 w-full"
          >
            <IconLogOut className="h-4 w-4" />
            Log out and switch account
          </button>
        </div>
      </div>
    );
  }

  return (
    <DashboardShell
      title="Teacher Dashboard"
      subtitle="Start live classes, manage active batches, and access audio recordings"
      userEmail={user.email || ""}
      userName={user.displayName}
      liveCount={liveRooms.length}
    >
      {msg && (
        <div className="rounded-xl border border-[#DFC9A6] bg-[#F7EFE0] px-4 py-3 text-sm font-medium text-[#5C4830]">
          {msg}
        </div>
      )}

      {/* KPI summary */}
      <section className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {[
          {
            label: "Active Batches",
            value: batches.length,
            sub: "Synced from portal",
            icon: IconUsers,
          },
          {
            label: "Live Classes",
            value: liveRooms.length,
            sub: liveRooms.length ? "In progress now" : "No classes running",
            icon: IconVideo,
            live: liveRooms.length > 0,
          },
          {
            label: "Recordings",
            value: recordings.length,
            sub: "Audio archives",
            icon: IconMic,
          },
          {
            label: "Storage Used",
            value: formatBytes(totalBytes),
            sub: "Local NVMe volume",
            icon: IconFolder,
          },
        ].map((stat) => {
          const Icon = stat.icon;
          return (
            <div
              key={stat.label}
              className="rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] p-4 shadow-sm"
            >
              <div className="flex items-center justify-between">
                <p className="text-xs font-semibold uppercase tracking-wide text-[#8A7D6B]">
                  {stat.label}
                </p>
                <span
                  className={`flex h-8 w-8 items-center justify-center rounded-xl ${
                    stat.live
                      ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200"
                      : "bg-[#F3ECE0] text-[#5C4830]"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </span>
              </div>
              <p
                className={`mt-2 text-2xl font-bold tracking-tight ${
                  stat.live ? "text-emerald-700" : "text-[#2C241B]"
                }`}
              >
                {stat.value}
              </p>
              <p className="mt-0.5 text-xs text-[#8A7D6B]">{stat.sub}</p>
            </div>
          );
        })}
      </section>

      {/* Live rooms */}
      {liveRooms.length > 0 && (
        <section className="space-y-3">
          <div className="flex items-center gap-2">
            <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" />
            <h2 className="text-sm font-semibold uppercase tracking-wide text-[#6E6252]">
              Live Right Now
            </h2>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            {liveRooms.map((r) => {
              const bName = r.batchId ? batchNameById.get(r.batchId) || r.batchId : "Instant room";
              return (
                <div
                  key={r.roomName}
                  className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-[#F7FBF8] px-4 py-3.5 shadow-sm"
                >
                  <span className="relative flex h-2.5 w-2.5 shrink-0">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-[#2C241B]">{bName}</p>
                    <p className="truncate font-mono text-[11px] text-[#7A6E5D]">{r.roomName}</p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      className="btn-secondary px-2.5 py-1.5 text-xs"
                      onClick={() => copyInviteLink(r.roomName)}
                      title="Copy meeting link"
                    >
                      {copiedId === r.roomName ? (
                        <IconCheck className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <IconCopy className="h-3.5 w-3.5" />
                      )}
                      <span className="hidden sm:inline">
                        {copiedId === r.roomName ? "Copied" : "Copy link"}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="btn-primary px-3.5 py-1.5 text-xs"
                      onClick={() => enterAsHost(r.roomName, r.batchId || "")}
                    >
                      Enter
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}

      {/* Batches */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-semibold text-[#2C241B]">Active Batches</h2>
            <p className="text-xs text-[#7A6E5D]">
              Each time you start a class, a brand-new unique meeting link is generated.
            </p>
          </div>
          <div className="relative w-full sm:w-64">
            <IconSearch className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#9C8F7D]" />
            <input
              className="input py-2 pl-8 text-xs"
              placeholder="Search batches or codes…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filteredBatches.map((b) => {
            const isLive = liveBatchIds.has(b.batchId) || !!b.currentRoom;
            const isCopied = !!b.currentRoom && copiedId === b.currentRoom;
            return (
              <div
                key={b.batchId}
                className="flex flex-col justify-between rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] p-4 shadow-sm transition hover:border-[#D7C9B2] hover:shadow-md"
              >
                <div className="flex items-start gap-3">
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#EFE6D5] text-xs font-bold text-[#3F3428] ring-1 ring-[#E2D5BE]">
                    {initials(b.name || b.batchId)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-semibold text-[#2C241B]">
                        {b.name || b.batchId}
                      </p>
                      {isLive && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold uppercase text-emerald-700 ring-1 ring-emerald-200">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" />
                          Live
                        </span>
                      )}
                    </div>
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-[#7A6E5D]">
                      {b.classCode && <span className="badge badge-brand">{b.classCode}</span>}
                      <span>
                        {b.studentCount != null ? `${b.studentCount} students` : "Roster synced"}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="mt-4 flex items-center gap-2 border-t border-[#F1EADE] pt-3">
                  <button
                    type="button"
                    className="btn-primary flex-1 px-3 py-2 text-xs"
                    disabled={starting === b.batchId}
                    onClick={() =>
                      b.currentRoom ? enterAsHost(b.currentRoom, b.batchId) : startClass(b.batchId)
                    }
                  >
                    {starting === b.batchId
                      ? "Starting…"
                      : b.currentRoom
                        ? "Join class"
                        : "Start class"}
                  </button>
                  {b.currentRoom && (
                    <button
                      type="button"
                      className="btn-secondary px-3 py-2 text-xs"
                      onClick={() => copyInviteLink(b.currentRoom!)}
                      title="Copy active meeting link"
                    >
                      {isCopied ? (
                        <IconCheck className="h-3.5 w-3.5 text-emerald-600" />
                      ) : (
                        <IconCopy className="h-3.5 w-3.5" />
                      )}
                      <span>{isCopied ? "Copied" : "Copy link"}</span>
                    </button>
                  )}
                </div>
              </div>
            );
          })}

          {filteredBatches.length === 0 && (
            <div className="col-span-full rounded-2xl border border-dashed border-[#DFD3BF] bg-[#FFFDF9] px-4 py-12 text-center text-sm text-[#8A7D6B]">
              {batches.length === 0
                ? "No active batches found in the portal. Mark a batch active there and reload."
                : "No batch matches your search."}
            </div>
          )}
        </div>
      </section>

      {/* Recordings */}
      <section className="space-y-3">
        <div>
          <h2 className="text-base font-semibold text-[#2C241B]">Class Recordings</h2>
          <p className="text-xs text-[#7A6E5D]">Audio-only MP3 archives saved from host recordings.</p>
        </div>
        <div className="overflow-hidden rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] shadow-sm">
          {recordings.length === 0 ? (
            <p className="px-4 py-10 text-center text-sm text-[#8A7D6B]">
              No recordings yet. Start a class and enable Record Audio inside the room.
            </p>
          ) : (
            <div className="divide-y divide-[#F1EADE]">
              {recordings.map((r) => (
                <div
                  key={r.name}
                  className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm transition hover:bg-[#FAF6EE]"
                >
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#F3ECE0] text-[#5C4830]">
                    <IconMic className="h-4 w-4" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate font-medium text-[#2C241B]">{r.name}</p>
                    <p className="text-xs text-[#8A7D6B]">
                      {formatBytes(r.size)} · {new Date(r.modified).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <button
                      type="button"
                      className="btn-secondary px-3 py-1.5 text-xs"
                      onClick={async () => {
                        const token = await idToken();
                        const q = `file=${encodeURIComponent(r.name)}${token ? `&token=${encodeURIComponent(token)}` : ""}`;
                        window.location.href = `/api/recordings?${q}`;
                      }}
                    >
                      <IconDownload className="h-3.5 w-3.5" />
                      Download
                    </button>
                    <button
                      type="button"
                      className="btn-danger-soft px-3 py-1.5 text-xs"
                      onClick={async () => {
                        if (!confirm(`Permanently delete ${r.name}? This cannot be undone.`)) return;
                        const res = await api(`/api/recordings?file=${encodeURIComponent(r.name)}`, {
                          method: "DELETE",
                        });
                        if (res.ok) {
                          setRecordings((list) => list.filter((x) => x.name !== r.name));
                        } else {
                          setMsg(
                            `Delete failed (HTTP ${res.status}): ${res.data?.error || "unknown"}`
                          );
                        }
                      }}
                    >
                      <IconTrash className="h-3.5 w-3.5" />
                      Delete
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </section>

      {Object.keys(links).length > 0 && (
        <div className="rounded-2xl border border-[#E2D5BE] bg-[#F6EFE2] p-4">
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-[#6E5A40]">
            Generated Room Links
          </p>
          {Object.entries(links).map(([batchId, link]) => (
            <p key={batchId} className="break-all text-xs text-[#3F3428]">
              {batchId}: {link}
            </p>
          ))}
        </div>
      )}
    </DashboardShell>
  );
}

export default function AdminHome() {
  return (
    <ClientOnly>
      <AdminHomeInner />
    </ClientOnly>
  );
}
