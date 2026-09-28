"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import ClientOnly from "@/components/ClientOnly";
import { useRouter } from "next/navigation";
import { api, idToken, signInWithGoogle, storeToken, useFirebaseUser } from "@/lib/client-auth";
import { IconMic, IconSearch } from "@/components/Icons";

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
interface Student {
  id: string;
  email: string;
  name?: string;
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

// Deterministic pastel per batch — cards feel distinct without a lookup.
const hue = (s: string) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);

function AdminHomeInner() {
  const { user, loading } = useFirebaseUser();
  const router = useRouter();
  const [isHost, setIsHost] = useState<boolean | null>(null);
  const [batches, setBatches] = useState<Batch[]>([]);
  const [liveRooms, setLiveRooms] = useState<LiveRoom[]>([]);
  const [selectedBatch, setSelectedBatch] = useState("");
  const [students, setStudents] = useState<Student[]>([]);
  const [links, setLinks] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState("");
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
        setMsg(`Could not load batches (HTTP ${res.status}${res.status === 0 ? " — network" : ""}: ${res.data?.error || "unknown"}).`);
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

  const toggleRoster = useCallback(
    async (batchId: string) => {
      if (selectedBatch === batchId) {
        setSelectedBatch("");
        setStudents([]);
        return;
      }
      setSelectedBatch(batchId);
      setStudents([]);
      const res = await api(`/api/admin?batch=${encodeURIComponent(batchId)}`, { method: "GET" });
      if (res.ok) setStudents(res.data.students || []);
    },
    [selectedBatch]
  );

  const startClass = async (batchId: string) => {
    setStarting(batchId);
    const res = await api("/api/room/create", { body: { batchId } });
    setStarting("");
    if (res.ok) {
      setLinks((l) => ({ ...l, [batchId]: res.data.link }));
      // Take the host straight into the class — no second click.
      await enterAsHost(res.data.roomName, batchId);
      loadAll();
    } else {
      setMsg(`Could not start the class (HTTP ${res.status}: ${res.data?.error || "unknown"}).`);
    }
  };

  const enterAsHost = async (room: string, batchId: string) => {
    const res = await api("/api/token", { body: { room, batchId } });
    if (res.status === 409) {
      setMsg(res.data.detail || "Already live on another device.");
      return;
    }
    if (res.ok) {
      storeToken(room, res.data);
      router.push(`/room/${encodeURIComponent(room)}?batch=${encodeURIComponent(batchId)}&authtoken=1`);
    }
  };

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

  if (loading) return <p className="p-6 text-center text-slate-400">Loading…</p>;
  if (!user)
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-slate-50">
        <div className="card w-full max-w-sm space-y-4 p-8 text-center">
          <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-gradient-to-br from-orange-500 to-rose-500 text-lg font-bold text-white">
            PC
          </div>
          <p className="text-sm text-slate-500">Sign in with your teacher account to open the console.</p>
          <button className="btn-primary w-full py-2.5" onClick={() => signInWithGoogle()}>
            Continue with Google
          </button>
        </div>
      </div>
    );
  if (isHost === false)
    return (
      <div className="flex min-h-screen items-center justify-center bg-slate-50">
        <div className="card max-w-sm p-8 text-center">
          <p className="text-lg font-semibold text-slate-800">Not a host account</p>
          <p className="mt-1 text-sm text-slate-500">
            This console is for portal teachers only. If you should have access, ask the admin to mark
            your portal account as teacher.
          </p>
        </div>
      </div>
    );

  return (
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100">
      {/* Top bar */}
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 shadow-sm backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-6 py-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500 to-rose-500 text-sm font-bold text-white shadow">
            PC
          </span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold text-slate-900">Proctored Classroom</p>
            <p className="hidden text-xs text-slate-400 sm:block">Teacher console</p>
          </div>
          <div className="ml-auto flex items-center gap-3">
            <span className="hidden max-w-48 truncate text-xs text-slate-500 md:block">{user.email}</span>
            <Link href="/reports" className="btn-secondary px-3 py-1.5 text-xs">
              Reports
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-8 px-6 py-8">
        {msg && (
          <div className="rounded-xl border border-orange-200 bg-orange-50 px-4 py-3 text-sm font-medium text-orange-700">
            {msg}
          </div>
        )}

        {/* Stat tiles */}
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[
            { label: "Active batches", value: batches.length, accent: "text-slate-900" },
            { label: "Live right now", value: liveRooms.length, accent: liveRooms.length ? "text-emerald-600" : "text-slate-900" },
            { label: "Recordings", value: recordings.length, accent: "text-slate-900" },
            {
              label: "Storage used",
              value: `${(recordings.reduce((a, r) => a + r.size, 0) / 1024 / 1024 / 1024).toFixed(1)} GB`,
              accent: "text-slate-900",
            },
          ].map((s) => (
            <div key={s.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
              <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{s.label}</p>
              <p className={`mt-1 text-2xl font-bold ${s.accent}`}>{s.value}</p>
            </div>
          ))}
        </div>

        {/* Live rooms */}
        {liveRooms.length > 0 && (
          <section>
            <h2 className="mb-3 flex items-center gap-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
              <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-500" /> Live rooms
            </h2>
            <div className="grid gap-3 sm:grid-cols-2">
              {liveRooms.map((r) => (
                <div
                  key={r.roomName}
                  className="flex items-center gap-3 rounded-2xl border border-emerald-200 bg-emerald-50/60 px-4 py-3 shadow-sm"
                >
                  <span className="relative flex h-2.5 w-2.5">
                    <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                    <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-emerald-500" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold text-slate-900">{r.roomName}</p>
                    <p className="text-xs text-slate-500">{r.batchId || "no batch"}</p>
                  </div>
                  <button className="btn-primary px-3 py-1.5 text-xs" onClick={() => enterAsHost(r.roomName, r.batchId || "")}>
                    Enter
                  </button>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* Batches */}
        <section>
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-bold text-slate-900">Your batches</h2>
              <p className="text-sm text-slate-500">Straight from the portal — active batches and enrollments.</p>
            </div>
            <div className="relative">
              <IconSearch className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                className="input w-56 py-1.5 pl-8 text-xs"
                placeholder="Search batches…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>
          </div>

          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {filteredBatches.map((b) => {
              const isLive = liveBatchIds.has(b.batchId) || !!b.currentRoom;
              return (
                <div
                  key={b.batchId}
                  className="group flex flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm transition hover:shadow-md"
                >
                  <div className="flex items-center gap-3 border-b border-slate-100 px-4 py-3.5">
                    <span
                      className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl text-sm font-bold text-white"
                      style={{ backgroundColor: `hsl(${hue(b.batchId)} 70% 45%)` }}
                    >
                      {initials(b.name || b.batchId)}
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-slate-900">{b.name || b.batchId}</p>
                      <p className="flex items-center gap-1.5 text-xs text-slate-400">
                        {b.classCode && <span className="badge badge-brand">{b.classCode}</span>}
                        {b.studentCount != null ? `${b.studentCount} students` : "—"}
                      </p>
                    </div>
                    {isLive && (
                      <span className="flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" /> Live
                      </span>
                    )}
                  </div>
                  <div className="flex flex-1 flex-wrap items-center gap-1.5 px-4 py-3">
                    <button
                      className="btn-primary px-3 py-1.5 text-xs"
                      disabled={starting === b.batchId}
                      onClick={() => startClass(b.batchId)}
                    >
                      {starting === b.batchId ? "Starting…" : b.currentRoom ? "New class" : "Start class"}
                    </button>
                    {b.currentRoom && (
                      <button className="btn-secondary px-3 py-1.5 text-xs" onClick={() => enterAsHost(b.currentRoom!, b.batchId)}>
                        Enter as host
                      </button>
                    )}
                    <Link className="btn-secondary px-3 py-1.5 text-xs" href={`/join?batch=${encodeURIComponent(b.batchId)}`}>
                      Join link
                    </Link>
                    <button className="btn-secondary px-3 py-1.5 text-xs" onClick={() => toggleRoster(b.batchId)}>
                      {selectedBatch === b.batchId ? "Hide roster" : "Roster"}
                    </button>
                  </div>
                  {selectedBatch === b.batchId && (
                    <div className="border-t border-slate-100 bg-slate-50/70 px-4 py-3">
                      <p className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-slate-400">
                        Roster — {students.length} active enrollments
                      </p>
                      <div className="grid max-h-56 gap-1 overflow-y-auto sm:grid-cols-2">
                        {students.map((s) => (
                          <div
                            key={s.id}
                            className="flex items-center gap-2 truncate rounded-md bg-white px-2.5 py-1.5 text-xs text-slate-700 shadow-sm"
                          >
                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-slate-200 text-[9px] font-bold text-slate-600">
                              {initials(s.name || s.email)}
                            </span>
                            <span className="truncate">
                              <span className="font-medium">{s.name || "—"}</span>
                              <span className="text-slate-400"> · {s.email || "no email"}</span>
                            </span>
                          </div>
                        ))}
                        {students.length === 0 && <p className="text-xs text-slate-400">No active enrollments.</p>}
                      </div>
                      <p className="mt-2 text-[10px] text-slate-400">Batch ID: {b.batchId}</p>
                    </div>
                  )}
                </div>
              );
            })}
            {filteredBatches.length === 0 && (
              <div className="col-span-full rounded-2xl border border-dashed border-slate-300 bg-white/60 px-4 py-12 text-center text-sm text-slate-400">
                {batches.length === 0
                  ? "No active batches found in the portal. Mark a batch active there and reload."
                  : "No batch matches that search."}
              </div>
            )}
          </div>
        </section>

        {/* Recordings */}
        <section>
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-slate-500">Class recordings (audio)</h2>
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
            {recordings.length === 0 && (
              <p className="px-4 py-10 text-center text-sm text-slate-400">
                No recordings yet. Start a class and click Host tools → Record.
              </p>
            )}
            {recordings.map((r) => (
              <div
                key={r.name}
                className="flex items-center gap-3 border-b border-slate-100 px-4 py-3 text-sm last:border-0 hover:bg-slate-50/60"
              >
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-rose-50 text-rose-500">
                  <IconMic className="h-4 w-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium text-slate-800">{r.name}</p>
                  <p className="text-xs text-slate-400">
                    {(r.size / 1024 / 1024).toFixed(1)} MB · {new Date(r.modified).toLocaleString()}
                  </p>
                </div>
                <button
                  className="btn-secondary shrink-0 px-3 py-1.5 text-xs"
                  onClick={async () => {
                    const token = await idToken();
                    const q = `file=${encodeURIComponent(r.name)}${token ? `&token=${encodeURIComponent(token)}` : ""}`;
                    window.location.href = `/api/recordings?${q}`;
                  }}
                >
                  Download
                </button>
                <button
                  className="btn-danger shrink-0 px-3 py-1.5 text-xs"
                  onClick={async () => {
                    if (!confirm(`Permanently delete ${r.name}? This cannot be undone.`)) return;
                    const res = await api(`/api/recordings?file=${encodeURIComponent(r.name)}`, { method: "DELETE" });
                    if (res.ok) {
                      setRecordings((list) => list.filter((x) => x.name !== r.name));
                    } else {
                      setMsg(`Delete failed (HTTP ${res.status}): ${res.data?.error || "unknown"}`);
                    }
                  }}
                >
                  Delete
                </button>
              </div>
            ))}
          </div>
        </section>

        {Object.keys(links).length > 0 && (
          <div className="rounded-2xl border border-orange-200 bg-orange-50 p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-orange-600">Permanent room links</p>
            {Object.entries(links).map(([batchId, link]) => (
              <p key={batchId} className="break-all text-xs text-slate-700">
                {batchId}: {link}
              </p>
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

export default function AdminHome() {
  return (
    <ClientOnly>
      <AdminHomeInner />
    </ClientOnly>
  );
}
