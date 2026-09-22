"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import ClientOnly from "@/components/ClientOnly";
import { api, signInWithGoogle, useFirebaseUser } from "@/lib/client-auth";

/**
 * /reports — host-only class reports. Batch → classes → students.
 * Rows = the batch roster ONLY (no host, co-host, guest, or bot rows).
 * Camera numbers are cron-sampled once a minute (±1 min); join/leave are
 * exact webhook times.
 */

interface Batch {
  batchId: string;
  name?: string;
  classCode?: string;
}
interface ClassRow {
  room: string;
  startedAt: number;
  endedAt: number | null;
  lengthMs: number;
  present: number;
  rosterSize: number;
  live: boolean;
}
interface StudentRow {
  email: string;
  name: string;
  present: boolean;
  firstJoin: number;
  lastLeave: number; // 0 = still inside when the class ended
  rejoins: number;
  offs: number;
  onMs: number;
  offMs: number;
  onlineMs: number;
  onPctOfClass: number;
  onPctOfOwn: number;
  kicks: number;
}
interface Detail {
  room: string;
  batchId: string;
  startedAt: number;
  endedAt: number | null;
  lengthMs: number;
  live: boolean;
  rosterSize: number;
  students: StudentRow[];
}

const dur = (ms: number) => {
  if (!ms || ms < 0) return "0m";
  const mins = Math.round(ms / 60000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
};
const clock = (ms: number) => (ms ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—");
const day = (ms: number) => (ms ? new Date(ms).toLocaleDateString([], { day: "2-digit", month: "short" }) : "—");

function ReportsInner() {
  const { user, loading } = useFirebaseUser();
  const [batches, setBatches] = useState<Batch[]>([]);
  const [batchId, setBatchId] = useState("");
  const [classes, setClasses] = useState<ClassRow[] | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");

  const loadBatches = useCallback(async () => {
    const res = await api("/api/admin", { method: "GET" });
    if (res.ok) setBatches(res.data.batches || []);
  }, []);

  const loadClasses = useCallback(async (batch: string) => {
    setError("");
    setDetail(null);
    setClasses(null);
    if (!batch) return;
    const res = await api(`/api/reports?batch=${encodeURIComponent(batch)}`, { method: "GET" });
    if (!res.ok) {
      setError(res.data.error === "host_only" ? "Host access only." : "Could not load classes.");
      return;
    }
    setClasses(res.data.classes || []);
  }, []);

  const loadDetail = useCallback(async (room: string) => {
    setError("");
    setDetail(null);
    const res = await api(`/api/reports?room=${encodeURIComponent(room)}`, { method: "GET" });
    if (!res.ok) {
      setError("Could not load this class report.");
      return;
    }
    setDetail(res.data as Detail);
  }, []);

  useEffect(() => {
    if (!user) return;
    loadBatches();
    const b = new URLSearchParams(window.location.search).get("batch") || "";
    if (b) {
      setBatchId(b);
      loadClasses(b);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  if (loading) return <p className="p-6 text-slate-400">Loading…</p>;
  if (!user)
    return (
      <div className="mx-auto flex min-h-screen max-w-md flex-col items-center justify-center gap-4">
        <p className="text-slate-400">Sign in to view reports.</p>
        <button className="btn-primary" onClick={() => signInWithGoogle()}>
          Continue with Google
        </button>
      </div>
    );

  return (
    <main className="mx-auto max-w-6xl space-y-4 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Class Reports</h1>
        <Link href="/admin" className="btn-ghost">
          Admin
        </Link>
      </header>

      {/* Batch picker */}
      <div className="flex flex-wrap items-center gap-2">
        <select
          className="input w-72"
          value={batchId}
          onChange={(e) => {
            setBatchId(e.target.value);
            loadClasses(e.target.value);
          }}
        >
          <option value="">Select a batch…</option>
          {batches.map((b) => (
            <option key={b.batchId} value={b.batchId}>
              {b.name || b.batchId}
              {b.classCode ? ` (${b.classCode})` : ""}
            </option>
          ))}
        </select>
        {detail && (
          <button
            className="btn-secondary"
            onClick={() => {
              setDetail(null);
              loadClasses(batchId);
            }}
          >
            ← All classes
          </button>
        )}
      </div>
      {error && <p className="text-sm text-rose-400">{error}</p>}

      {/* Class list */}
      {!detail && batchId && classes && (
        <div className="card overflow-hidden">
          {classes.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-slate-400">
              No classes yet for this batch. Reports appear after a class ends (live classes show too).
            </p>
          )}
          {classes.map((c) => (
            <button
              key={c.room}
              className="flex w-full items-center justify-between border-b border-slate-100 px-4 py-3 text-left text-sm hover:bg-slate-50 last:border-0"
              onClick={() => loadDetail(c.room)}
            >
              <span className="flex items-center gap-2">
                <span className="font-medium">
                  {day(c.startedAt)} · {clock(c.startedAt)}
                </span>
                {c.live && <span className="badge badge-brand">LIVE</span>}
              </span>
              <span className="flex items-center gap-4 text-slate-500">
                <span>{dur(c.lengthMs)}</span>
                <span>
                  {c.live ? `of ${c.rosterSize} students` : `${c.present}/${c.rosterSize} present`}
                </span>
                <span className="text-slate-300">›</span>
              </span>
            </button>
          ))}
        </div>
      )}

      {/* One class detail */}
      {detail && (
        <>
          <div className="card flex flex-wrap items-center gap-x-6 gap-y-1 px-4 py-3 text-sm">
            <span className="font-semibold">{detail.room}</span>
            {detail.live && <span className="badge badge-brand">LIVE</span>}
            <span className="text-slate-500">
              {day(detail.startedAt)} · {clock(detail.startedAt)} –{" "}
              {detail.endedAt ? clock(detail.endedAt) : "now"}
            </span>
            <span className="text-slate-500">Length: {dur(detail.lengthMs)}</span>
            <span className="text-slate-500">
              Present: {detail.students.filter((s) => s.present).length}/{detail.rosterSize}
            </span>
          </div>

          <div className="card overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs uppercase text-slate-500">
                <tr>
                  <th className="px-3 py-2">Attendance</th>
                  <th>Student</th>
                  <th>Joined</th>
                  <th>Left</th>
                  <th>Video OFF count</th>
                  <th>Video ON total</th>
                  <th>ON % of class</th>
                  <th>ON % of own time</th>
                  <th>Kicked (5-min rule)</th>
                  <th>Rejoins</th>
                </tr>
              </thead>
              <tbody>
                {detail.students.map((s) => (
                  <tr key={s.email} className="border-t border-slate-100">
                    <td className="px-3 py-2">
                      {s.present ? (
                        <span className="badge bg-emerald-100 text-emerald-700">Present</span>
                      ) : (
                        <span className="badge bg-rose-100 text-rose-600">Absent</span>
                      )}
                    </td>
                    <td>
                      <span className="font-medium">{s.name}</span>
                      <span className="block text-xs text-slate-400">{s.email}</span>
                    </td>
                    <td>{s.present ? clock(s.firstJoin) : "—"}</td>
                    <td>
                      {!s.present ? "—" : s.lastLeave === 0 ? <span className="text-emerald-600">still in</span> : clock(s.lastLeave)}
                    </td>
                    <td>{s.present ? s.offs : "—"}</td>
                    <td className="text-emerald-600">{s.present ? dur(s.onMs) : "—"}</td>
                    <td>{s.present ? `${s.onPctOfClass}%` : "—"}</td>
                    <td>{s.present ? `${s.onPctOfOwn}%` : "—"}</td>
                    <td>{s.present ? s.kicks : "—"}</td>
                    <td>{s.present ? s.rejoins : "—"}</td>
                  </tr>
                ))}
                {detail.students.length === 0 && (
                  <tr>
                    <td colSpan={10} className="py-4 text-center text-slate-400">
                      No students enrolled in this batch.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-slate-400">
            Camera times are sampled by the server once a minute (±1 min). Join/leave times are exact.
            Students only — staff and guests are never listed.
          </p>
        </>
      )}
    </main>
  );
}

export default function ReportsPage() {
  return (
    <ClientOnly>
      <ReportsInner />
    </ClientOnly>
  );
}
