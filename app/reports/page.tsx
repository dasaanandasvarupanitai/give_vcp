"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import ClientOnly from "@/components/ClientOnly";
import DashboardShell from "@/components/DashboardShell";
import { api, signInWithGoogle, signOutUser, useFirebaseUser } from "@/lib/client-auth";
import { IconDownload, IconLogOut } from "@/components/Icons";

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
const clock = (ms: number) =>
  ms ? new Date(ms).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "—";
const day = (ms: number) =>
  ms ? new Date(ms).toLocaleDateString([], { weekday: "short", day: "2-digit", month: "short" }) : "—";

type SortKey =
  | "name"
  | "firstJoin"
  | "onMs"
  | "onPctOfClass"
  | "onPctOfOwn"
  | "offs"
  | "kicks"
  | "rejoins";

function ReportsInner() {
  const { user, loading } = useFirebaseUser();
  const [batches, setBatches] = useState<Batch[]>([]);
  const [batchId, setBatchId] = useState("");
  const [classes, setClasses] = useState<ClassRow[] | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState("");
  const [authError, setAuthError] = useState("");
  const [sortKey, setSortKey] = useState<SortKey>("firstJoin");
  const [sortAsc, setSortAsc] = useState(true);

  const loadBatches = useCallback(async () => {
    const res = await api("/api/admin", { method: "GET" });
    if (res.ok) setBatches(res.data.batches || []);
    else if (res.status === 403) setError("Host access only.");
  }, []);

  const loadClasses = useCallback(async (batch: string) => {
    setError("");
    setDetail(null);
    setClasses(null);
    if (!batch) return;
    const res = await api(`/api/reports?batch=${encodeURIComponent(batch)}`, { method: "GET" });
    if (!res.ok) {
      setError(res.data?.error === "host_only" ? "Host access only." : "Could not load classes.");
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
      const cmp =
        typeof av === "string"
          ? av.localeCompare(bv as string)
          : (av as number) - (bv as number);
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
      "Student",
      "Email",
      "Attendance",
      "Joined",
      "Left",
      "Video OFF count",
      "Video ON total",
      "ON % of class",
      "ON % of own time",
      "Kicked",
      "Rejoins",
    ];
    const rows = detail.students.map((s) => [
      s.name,
      s.email,
      s.present ? "Present" : "Absent",
      s.present ? new Date(s.firstJoin).toLocaleTimeString() : "",
      !s.present ? "" : s.lastLeave === 0 ? "still in" : new Date(s.lastLeave).toLocaleTimeString(),
      s.present ? String(s.offs) : "",
      s.present ? dur(s.onMs) : "",
      s.present ? `${s.onPctOfClass}%` : "",
      s.present ? `${s.onPctOfOwn}%` : "",
      s.present ? String(s.kicks) : "",
      s.present ? String(s.rejoins) : "",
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
      className={`cursor-pointer select-none whitespace-nowrap px-3 py-2.5 transition hover:text-[#2C241B] ${className}`}
      onClick={() => {
        if (sortKey === key) setSortAsc((v) => !v);
        else {
          setSortKey(key);
          setSortAsc(key === "name");
        }
      }}
    >
      {label}
      {sortKey === key && <span className="ml-1 text-[#7A5E38]">{sortAsc ? "↑" : "↓"}</span>}
    </th>
  );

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
            ? "This domain is not authorized in Firebase Auth. Open the app via http://localhost:3000/reports."
            : "Google sign-in failed. Please try again."
      );
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#FAF7F2] text-sm text-[#7A6E5D]">
        Loading reports…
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
          <h1 className="mt-4 text-lg font-semibold text-[#2C241B]">Class Reports</h1>
          <p className="mt-1 text-sm text-[#7A6E5D]">Sign in with your teacher account to view reports.</p>
          <button type="button" className="btn-primary mt-6 w-full py-2.5" onClick={handleGoogleLogin}>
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

  return (
    <DashboardShell
      title="Class Reports"
      subtitle="Attendance records and camera proctoring analytics"
      userEmail={user.email || ""}
      userName={user.displayName}
    >
      {/* Batch picker */}
      <div className="flex flex-wrap items-center gap-3">
        <select
          className="input w-full sm:w-80"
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
            type="button"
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
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          <span>{error}</span>
          {error === "Host access only." && (
            <button
              type="button"
              className="btn-secondary px-3 py-1.5 text-xs"
              onClick={() => signOutUser()}
            >
              <IconLogOut className="h-3.5 w-3.5" />
              Switch account
            </button>
          )}
        </div>
      )}

      {!batchId && !error && (
        <div className="rounded-2xl border border-dashed border-[#DFD3BF] bg-[#FFFDF9] px-4 py-14 text-center text-sm text-[#8A7D6B]">
          Select a batch above to view attendance and camera reports.
        </div>
      )}

      {/* Class list */}
      {!detail && batchId && classes && (
        <div className="space-y-3">
          {classes.length === 0 && (
            <div className="rounded-2xl border border-dashed border-[#DFD3BF] bg-[#FFFDF9] px-4 py-14 text-center text-sm text-[#8A7D6B]">
              No classes yet for this batch. Reports appear after a class ends — live classes show too.
            </div>
          )}
          {classes.map((c) => {
            const pct = c.live
              ? null
              : c.rosterSize
                ? Math.round((c.present / c.rosterSize) * 100)
                : 0;
            return (
              <button
                type="button"
                key={c.room}
                className="group flex w-full items-center gap-4 rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] px-5 py-4 text-left shadow-sm transition hover:border-[#C9B79C] hover:shadow-md"
                onClick={() => loadDetail(c.room)}
              >
                <div className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-xl bg-[#F3ECE0] text-center leading-none">
                  <span className="text-[10px] font-bold uppercase text-[#7A6E5D]">
                    {c.startedAt
                      ? new Date(c.startedAt).toLocaleDateString([], { month: "short" })
                      : "—"}
                  </span>
                  <span className="text-sm font-bold text-[#2C241B]">
                    {c.startedAt ? new Date(c.startedAt).getDate() : "—"}
                  </span>
                </div>
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 font-semibold text-[#2C241B]">
                    {day(c.startedAt)} · {clock(c.startedAt)}
                    {c.live && (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700 ring-1 ring-emerald-200">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" /> Live
                      </span>
                    )}
                  </p>
                  <p className="mt-0.5 font-mono text-xs text-[#8A7D6B]">Room {c.room}</p>
                </div>
                <div className="hidden shrink-0 text-right sm:block">
                  <p className="text-sm font-semibold text-[#2C241B]">{dur(c.lengthMs)}</p>
                  <p className="text-xs text-[#8A7D6B]">length</p>
                </div>
                <div className="w-28 shrink-0 text-right">
                  {c.live ? (
                    <p className="text-sm font-medium text-emerald-700">running now</p>
                  ) : (
                    <>
                      <p className="text-sm font-semibold text-[#2C241B]">
                        {c.present}/{c.rosterSize}
                      </p>
                      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#EFE6D5]">
                        <div
                          className={`h-full rounded-full ${
                            pct && pct >= 80
                              ? "bg-emerald-500"
                              : pct && pct >= 50
                                ? "bg-amber-600"
                                : "bg-rose-400"
                          }`}
                          style={{ width: `${pct || 0}%` }}
                        />
                      </div>
                      <p className="mt-0.5 text-[10px] text-[#8A7D6B]">{pct}% present</p>
                    </>
                  )}
                </div>
                <span className="shrink-0 text-[#B8A992] transition group-hover:translate-x-0.5 group-hover:text-[#5C4830]">
                  ›
                </span>
              </button>
            );
          })}
        </div>
      )}

      {/* One class detail */}
      {detail && (
        <>
          {summary && (
            <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
              {[
                {
                  label: "Attendance",
                  value: `${summary.attendancePct}%`,
                  sub: `${summary.present}/${summary.total} present`,
                },
                {
                  label: "Class length",
                  value: dur(detail.lengthMs),
                  sub: detail.live ? "still running" : "ended",
                },
                { label: "Avg camera ON", value: `${summary.avgOn}%`, sub: "of class time" },
                { label: "Camera kicks", value: String(summary.kicks), sub: "5-min rule" },
              ].map((t) => (
                <div
                  key={t.label}
                  className="rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] p-4 shadow-sm"
                >
                  <p className="text-xs font-semibold uppercase tracking-wide text-[#8A7D6B]">
                    {t.label}
                  </p>
                  <p className="mt-1 text-2xl font-bold text-[#2C241B]">{t.value}</p>
                  <p className="text-xs text-[#8A7D6B]">{t.sub}</p>
                </div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] px-5 py-3 text-sm shadow-sm">
            <span className="font-semibold text-[#2C241B]">
              {day(detail.startedAt)} · {clock(detail.startedAt)}
              {detail.endedAt ? ` – ${clock(detail.endedAt)}` : " – now"}
            </span>
            {detail.live && (
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700 ring-1 ring-emerald-200">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-500" /> Live
              </span>
            )}
            <span className="ml-auto flex gap-2">
              <button type="button" className="btn-secondary px-3 py-1.5 text-xs" onClick={exportCsv}>
                <IconDownload className="h-3.5 w-3.5" />
                Export CSV
              </button>
            </span>
          </div>

          <div className="overflow-x-auto rounded-2xl border border-[#EAE2D3] bg-[#FFFDF9] shadow-sm">
            <table className="w-full text-left text-sm">
              <thead className="border-b border-[#EAE2D3] bg-[#F5EFE4] text-[11px] uppercase tracking-wide text-[#6E6252]">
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
                  <tr key={s.email} className="border-t border-[#F1EADE] hover:bg-[#FAF6EE]">
                    <td className="max-w-56 px-3 py-2.5">
                      <span className="block truncate font-medium text-[#2C241B]">{s.name}</span>
                      <span className="block truncate text-xs text-[#8A7D6B]">{s.email}</span>
                    </td>
                    <td className="px-3 py-2.5">
                      {s.present ? (
                        <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                          Present
                        </span>
                      ) : (
                        <span className="rounded-full bg-rose-50 px-2 py-0.5 text-[11px] font-semibold text-rose-700 ring-1 ring-rose-200">
                          Absent
                        </span>
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      {s.present ? clock(s.firstJoin) : "—"}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5">
                      {!s.present ? (
                        "—"
                      ) : s.lastLeave === 0 ? (
                        <span className="font-medium text-emerald-700">still in</span>
                      ) : (
                        clock(s.lastLeave)
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right">{s.present ? s.offs : "—"}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right font-medium text-emerald-700">
                      {s.present ? dur(s.onMs) : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {s.present ? `${s.onPctOfClass}%` : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {s.present ? `${s.onPctOfOwn}%` : "—"}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {s.present ? (
                        s.kicks ? (
                          <span className="font-semibold text-rose-600">{s.kicks}</span>
                        ) : (
                          "0"
                        )
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      {s.present ? (
                        s.kickedMs ? (
                          <span className="text-rose-600">{dur(s.kickedMs)}</span>
                        ) : (
                          "0m"
                        )
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right">{s.present ? s.rejoins : "—"}</td>
                  </tr>
                ))}
                {detail.students.length === 0 && (
                  <tr>
                    <td colSpan={11} className="px-3 py-10 text-center text-[#8A7D6B]">
                      No students enrolled in this batch.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
          <p className="text-xs text-[#8A7D6B]">
            Camera times are sampled by the server once a minute (±1 min). Join/leave times are
            exact. Students only — staff and guests are never listed.
          </p>
        </>
      )}
    </DashboardShell>
  );
}

export default function ReportsPage() {
  return (
    <ClientOnly>
      <ReportsInner />
    </ClientOnly>
  );
}
