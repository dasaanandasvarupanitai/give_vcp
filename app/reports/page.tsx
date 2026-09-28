"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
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
  kicks: number;
  kickedMs: number;
  onPctOfClass: number;
  onPctOfOwn: number;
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
const day = (ms: number) => (ms ? new Date(ms).toLocaleDateString([], { weekday: "short", day: "2-digit", month: "short" }) : "—");

type SortKey = "name" | "firstJoin" | "onMs" | "onPctOfClass" | "onPctOfOwn" | "offs" | "kicks" | "rejoins";

function ReportsInner() {
  const { user, loading } = useFirebaseUser();
  const [batches, setBatches] = useState<Batch[]>([]);
  const [batchId, setBatchId] = useState("");
  const [classes, setClasses] = useState<ClassRow[] | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("firstJoin");
  const [sortAsc, setSortAsc] = useState(true);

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

  const sortedStudents = useMemo(() => {
    if (!detail) return [];
    const arr = [...detail.students];
    arr.sort((a, b) => {
      const av = a[sortKey] as string | number;
      const bv = b[sortKey] as string | number;
      const cmp = typeof av === "string" ? av.localeCompare(bv as string) : (av as number) - (bv as number);
      return sortAsc ? cmp : -cmp;
    });
    return arr;
  }, [detail, sortKey, sortAsc]);

  const summary = useMemo(() => {
    if (!detail) return null;
    const present = detail.students.filter((s) => s.present);
    const avgOn = present.length
      ? Math.round(present.reduce((a, s) => a + s.onPctOfClass, 0) / present.length)
      : 0;
    const kicks = detail.students.reduce((a, s) => a + s.kicks, 0);
    return {
      present: present.length,
      total: detail.rosterSize,
      attendancePct: detail.rosterSize ? Math.round((present.length / detail.rosterSize) * 100) : 0,
      avgOn,
      kicks,
    };
  }, [detail]);

  const exportCsv = useCallback(() => {
    if (!detail) return;
    const head = [
      "Student", "Email", "Attendance", "Joined", "Left", "Video OFF count",
      "Video ON total", "ON % of class", "ON % of own time", "Kicked", "Rejoins",
    ];
    const rows = detail.students.map((s) => [
      s.name, s.email, s.present ? "Present" : "Absent",
      s.present ? new Date(s.firstJoin).toLocaleTimeString() : "",
      !s.present ? "" : s.lastLeave === 0 ? "still in" : new Date(s.lastLeave).toLocaleTimeString(),
      s.present ? String(s.offs) : "", s.present ? dur(s.onMs) : "",
      s.present ? `${s.onPctOfClass}%` : "", s.present ? `${s.onPctOfOwn}%` : "",
      s.present ? String(s.kicks) : "", s.present ? String(s.rejoins) : "",
    ]);
    const csv = [head, ...rows]
      .map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url;
    a.download = `report-${detail.room}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }, [detail]);

  const th = (key: SortKey, label: string, className = "") => (
    <th
      className={`cursor-pointer select-none whitespace-nowrap px-3 py-2.5 transition hover:text-slate-700 ${className}`}
      onClick={() => {
        if (sortKey === key) setSortAsc((v) => !v);
        else {
          setSortKey(key);
          setSortAsc(key === "name");
        }
      }}
    >
      {label}
      {sortKey === key && <span className="ml-0.5 text-orange-500">{sortAsc ? "↑" : "↓"}</span>}
    </th>
  );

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
    <div className="min-h-screen bg-gradient-to-b from-slate-50 to-slate-100">
      <header className="sticky top-0 z-20 border-b border-slate-200 bg-white/90 shadow-sm backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center gap-3 px-6 py-3">
          <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-orange-500 to-rose-500 text-sm font-bold text-white shadow">
            PC
          </span>
          <div>
            <p className="text-sm font-semibold text-slate-900">Class Reports</p>
            <p className="hidden text-xs text-slate-400 sm:block">Attendance &amp; camera analytics</p>
          </div>
          <Link href="/admin" className="btn-secondary ml-auto px-3 py-1.5 text-xs">
            Admin
          </Link>
        </div>
      </header>

      <main className="mx-auto max-w-6xl space-y-5 px-6 py-8">
        {/* Batch picker */}
        <div className="flex flex-wrap items-center gap-3">
          <select
            className="input w-80"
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
        {error && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-600">{error}</div>
        )}

        {/* Class list */}
        {!detail && batchId && classes && (
          <div className="space-y-3">
            {classes.length === 0 && (
              <div className="rounded-2xl border border-dashed border-slate-300 bg-white/60 px-4 py-14 text-center text-sm text-slate-400">
                No classes yet for this batch. Reports appear after a class ends — live classes show too.
              </div>
            )}
            {classes.map((c) => {
              const pct = c.live ? null : c.rosterSize ? Math.round((c.present / c.rosterSize) * 100) : 0;
              return (
                <button
                  key={c.room}
                  className="group flex w-full items-center gap-4 rounded-2xl border border-slate-200 bg-white px-5 py-4 text-left shadow-sm transition hover:border-orange-200 hover:shadow-md"
                  onClick={() => loadDetail(c.room)}
                >
                  <div className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl bg-slate-50 text-center leading-none">
                    <span className="text-[10px] font-bold uppercase text-slate-400">
                      {c.startedAt ? new Date(c.startedAt).toLocaleDateString([], { month: "short" }) : "—"}
                    </span>
                    <span className="text-sm font-bold text-slate-700">
                      {c.startedAt ? new Date(c.startedAt).getDate() : "—"}
                    </span>
                  </div>
                  <div className="min-w-0 flex-1">
                    <p className="flex items-center gap-2 font-semibold text-slate-900">
                      {day(c.startedAt)} · {clock(c.startedAt)}
                      {c.live && (
                        <span className="flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700">
                          <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" /> Live
                        </span>
                      )}
                    </p>
                    <p className="mt-0.5 text-xs text-slate-400">Room {c.room}</p>
                  </div>
                  <div className="hidden shrink-0 text-right sm:block">
                    <p className="text-sm font-semibold text-slate-700">{dur(c.lengthMs)}</p>
                    <p className="text-xs text-slate-400">length</p>
                  </div>
                  <div className="w-28 shrink-0 text-right">
                    {c.live ? (
                      <p className="text-sm font-medium text-emerald-600">running now</p>
                    ) : (
                      <>
                        <p className="text-sm font-semibold text-slate-700">
                          {c.present}/{c.rosterSize}
                        </p>
                        <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-slate-100">
                          <div
                            className={`h-full rounded-full ${pct && pct >= 80 ? "bg-emerald-500" : pct && pct >= 50 ? "bg-amber-500" : "bg-rose-400"}`}
                            style={{ width: `${pct || 0}%` }}
                          />
                        </div>
                        <p className="mt-0.5 text-[10px] text-slate-400">{pct}% present</p>
                      </>
                    )}
                  </div>
                  <span className="shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-orange-400">›</span>
                </button>
              );
            })}
          </div>
        )}

        {/* One class detail */}
        {detail && (
          <>
            {/* Summary tiles */}
            {summary && (
              <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
                {[
                  { label: "Attendance", value: `${summary.attendancePct}%`, sub: `${summary.present}/${summary.total} present` },
                  { label: "Class length", value: dur(detail.lengthMs), sub: detail.live ? "still running" : "ended" },
                  { label: "Avg camera ON", value: `${summary.avgOn}%`, sub: "of class time" },
                  { label: "Camera kicks", value: String(summary.kicks), sub: "5-min rule" },
                ].map((t) => (
                  <div key={t.label} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
                    <p className="text-xs font-medium uppercase tracking-wide text-slate-400">{t.label}</p>
                    <p className="mt-1 text-2xl font-bold text-slate-900">{t.value}</p>
                    <p className="text-xs text-slate-400">{t.sub}</p>
                  </div>
                ))}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-2xl border border-slate-200 bg-white px-5 py-3 text-sm shadow-sm">
              <span className="font-semibold text-slate-900">
                {day(detail.startedAt)} · {clock(detail.startedAt)}
                {detail.endedAt ? ` – ${clock(detail.endedAt)}` : " – now"}
              </span>
              {detail.live && (
                <span className="flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" /> Live
                </span>
              )}
              <span className="ml-auto flex gap-2">
                <button className="btn-secondary px-3 py-1.5 text-xs" onClick={exportCsv}>
                  Export CSV
                </button>
              </span>
            </div>

            <div className="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-sm">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase tracking-wide text-slate-500">
                  <tr>
                    {th("name", "Student")}
                    <th className="whitespace-nowrap px-3 py-2.5">Attendance</th>
                    {th("firstJoin", "Joined")}
                    <th className="whitespace-nowrap px-3 py-2.5">Left</th>
                    {th("offs", "Video OFF", "text-right")}
                    {th("onMs", "Video ON", "text-right")}
                    {th("onPctOfClass", "ON % class", "text-right")}
                    {th("onPctOfOwn", "ON % own", "text-right")}
                    {th("kicks", "Kicks", "text-right")}
                    <th className="whitespace-nowrap px-3 py-2.5 text-right">Time kicked</th>
                    {th("rejoins", "Rejoins", "text-right")}
                  </tr>
                </thead>
                <tbody>
                  {sortedStudents.map((s) => (
                    <tr key={s.email} className="border-t border-slate-100 hover:bg-slate-50/60">
                      <td className="max-w-56 px-3 py-2.5">
                        <span className="block truncate font-medium text-slate-900">{s.name}</span>
                        <span className="block truncate text-xs text-slate-400">{s.email}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        {s.present ? (
                          <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">Present</span>
                        ) : (
                          <span className="rounded-full bg-rose-100 px-2 py-0.5 text-[11px] font-semibold text-rose-600">Absent</span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5">{s.present ? clock(s.firstJoin) : "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        {!s.present ? "—" : s.lastLeave === 0 ? <span className="font-medium text-emerald-600">still in</span> : clock(s.lastLeave)}
                      </td>
                      <td className="px-3 py-2.5 text-right">{s.present ? s.offs : "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium text-emerald-700">{s.present ? dur(s.onMs) : "—"}</td>
                      <td className="px-3 py-2.5 text-right">{s.present ? `${s.onPctOfClass}%` : "—"}</td>
                      <td className="px-3 py-2.5 text-right">{s.present ? `${s.onPctOfOwn}%` : "—"}</td>
                      <td className="px-3 py-2.5 text-right">{s.present ? (s.kicks ? <span className="font-semibold text-rose-600">{s.kicks}</span> : "0") : "—"}</td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right">{s.present ? (s.kickedMs ? <span className="text-rose-500">{dur(s.kickedMs)}</span> : "0m") : "—"}</td>
                      <td className="px-3 py-2.5 text-right">{s.present ? s.rejoins : "—"}</td>
                    </tr>
                  ))}
                  {detail.students.length === 0 && (
                    <tr>
                      <td colSpan={10} className="px-3 py-10 text-center text-slate-400">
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
    </div>
  );
}

export default function ReportsPage() {
  return (
    <ClientOnly>
      <ReportsInner />
    </ClientOnly>
  );
}
