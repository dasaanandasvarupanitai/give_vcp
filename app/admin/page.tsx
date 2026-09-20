"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import ClientOnly from "@/components/ClientOnly";
import { useRouter } from "next/navigation";
import { api, idToken, signInWithGoogle, storeToken, useFirebaseUser } from "@/lib/client-auth";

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
          JSON.stringify({ at: Date.now(), batches: res.data.batches || [], liveRooms: res.data.liveRooms || [], recordings })
        );
      } else {
        setBatches([]);
        setMsg(`Could not load batches (HTTP ${res.status}${res.status === 0 ? " — network" : ""}: ${res.data?.error || "unknown"}).`);
      }
      const rec = await api("/api/recordings", { method: "GET" });
      if (rec.ok) setRecordings(rec.data.recordings || []);
    } catch (err: any) {
      setMsg(`Load failed: ${err?.message || "unknown error"}`);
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
      const res = await api(`/api/admin?batch=${encodeURIComponent(batchId)}`, { method: "GET" });
      if (res.ok) setStudents(res.data.students || []);
    },
    [selectedBatch]
  );

  const startClass = async (batchId: string) => {
    const res = await api("/api/room/create", { body: { batchId } });
    if (res.ok) {
      setLinks((l) => ({ ...l, [batchId]: res.data.link }));
      // Take the host straight into the class — no second click.
      await enterAsHost(res.data.roomName, batchId);
      loadAll();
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

  if (loading) return <p className="p-6 text-center text-slate-400">Loading…</p>;
  if (!user)
    return (
      <div className="flex min-h-screen flex-col items-center justify-center gap-4 bg-white">
        <p className="text-slate-500">Sign in to continue.</p>
        <button className="btn-primary" onClick={() => signInWithGoogle()}>
          Continue with Google
        </button>
      </div>
    );
  if (isHost === false)
    return (
      <div className="flex min-h-screen items-center justify-center bg-white">
        <p className="text-red-500">This account is not a host. Hosts come from the portal's teacher list.</p>
      </div>
    );

  return (
    <div className="min-h-screen bg-slate-50">
      {/* Top bar */}
      <header className="room-header sticky top-0 z-10 shadow-sm">
        <div className="flex items-center gap-3">
          <span
            className="flex h-8 w-8 items-center justify-center rounded-lg text-sm font-bold text-white"
            style={{ backgroundColor: "hsl(var(--brand))" }}
          >
            PC
          </span>
          <span className="font-semibold">Proctored Classroom</span>
          <span className="badge badge-brand">Admin</span>
        </div>
        <div className="flex items-center gap-3">
          <span className="hidden text-xs text-slate-500 sm:block">{user.email}</span>
          <Link href="/reports" className="btn-secondary px-3 py-1.5 text-xs">
            Reports
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-5xl space-y-6 p-6">
        {msg && <p className="text-sm font-medium text-orange-600">{msg}</p>}

        <div>
          <h1 className="text-xl font-bold text-slate-900">Batches</h1>
          <p className="mt-0.5 text-sm text-slate-500">
            Live from the portal — active batches and active enrollments. Read-only.
          </p>
        </div>

        {/* Batch table */}
        <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs uppercase tracking-wide text-slate-500">
                <th className="px-4 py-3">Batch</th>
                <th className="px-4 py-3">Class code</th>
                <th className="px-4 py-3">Enrolled</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <Fragment key={b.batchId}>
                  <tr className="border-b border-slate-100 hover:bg-slate-50/60">
                    <td className="px-4 py-3 font-medium text-slate-900">{b.name || b.batchId}</td>
                    <td className="px-4 py-3">
                      {b.classCode ? (
                        <span className="badge badge-brand">{b.classCode}</span>
                      ) : (
                        <span className="text-slate-400">—</span>
                      )}
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {b.studentCount != null ? `${b.studentCount} students` : "—"}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap justify-end gap-1.5">
                        <button className="btn-primary px-3 py-1.5 text-xs" onClick={() => startClass(b.batchId)}>
                          Start class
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
                    </td>
                  </tr>
                  {selectedBatch === b.batchId && (
                    <tr className="border-b border-slate-100 bg-slate-50/60">
                      <td colSpan={4} className="px-4 py-3">
                        <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
                          Roster — {students.length} active enrollments
                        </p>
                        <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
                          {students.map((s) => (
                            <div key={s.id} className="truncate rounded-md bg-white px-2.5 py-1.5 text-xs text-slate-700 shadow-sm">
                              <span className="font-medium">{s.name || "—"}</span>
                              <span className="text-slate-400"> · {s.email || "no email"}</span>
                            </div>
                          ))}
                          {students.length === 0 && (
                            <p className="text-slate-400">No active enrollments.</p>
                          )}
                        </div>
                        <p className="mt-2 text-[11px] text-slate-400">Batch ID: {b.batchId}</p>
                      </td>
                    </tr>
                  )}
                </Fragment>
              ))}
              {batches.length === 0 && (
                <tr>
                  <td colSpan={4} className="px-4 py-10 text-center text-slate-400">
                    No active batches found in the portal. Mark a batch active there and reload.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Live rooms */}
        <div>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Live rooms</h2>
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            {liveRooms.length === 0 && (
              <p className="px-4 py-6 text-center text-sm text-slate-400">None right now.</p>
            )}
            {liveRooms.map((r) => (
              <div key={r.roomName} className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 text-sm last:border-0">
                <span className="flex items-center gap-2">
                  <span className="h-2 w-2 rounded-full bg-green-500" />
                  <span className="font-medium">{r.roomName}</span>
                  <span className="text-slate-400">({r.batchId || "no batch"})</span>
                </span>
                <button className="btn-secondary px-3 py-1.5 text-xs" onClick={() => enterAsHost(r.roomName, r.batchId || "")}>
                  Enter
                </button>
              </div>
            ))}
          </div>
        </div>

        {/* Recordings */}
        <div>
          <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">
            Class recordings (audio)
          </h2>
          <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
            {recordings.length === 0 && (
              <p className="px-4 py-6 text-center text-sm text-slate-400">
                No recordings yet. Start a class and click Host tools → Record.
              </p>
            )}
            {recordings.map((r) => (
              <div key={r.name} className="flex items-center justify-between border-b border-slate-100 px-4 py-2.5 text-sm last:border-0">
                <div className="min-w-0">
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
        </div>

        {Object.keys(links).length > 0 && (
          <div className="rounded-xl border border-orange-200 bg-orange-50 p-4">
            <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-orange-600">
              Permanent room links
            </p>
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
