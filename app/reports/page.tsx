"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import ClientOnly from "@/components/ClientOnly";
import { api, signInWithGoogle, useFirebaseUser } from "@/lib/client-auth";

interface Aggregate {
  identity: string;
  name: string;
  sessions: number;
  total_online_ms: number;
  camera_on_ms: number;
  camera_off_ms: number;
  rejoin_count: number;
  camera_violations: number;
}

const fmt = (ms: number) => {
  if (!ms || ms < 0) return "0m";
  const mins = Math.round(ms / 60000);
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
};

function ReportsInner() {
  const { user, loading } = useFirebaseUser();
  const [batchId, setBatchId] = useState("");
  const [rows, setRows] = useState<Aggregate[]>([]);
  const [error, setError] = useState("");

  const load = useCallback(async (batch: string) => {
    setError("");
    setRows([]);
    if (!batch) return;
    const res = await api(`/api/reports?batch=${encodeURIComponent(batch)}`, { method: "GET" });
    if (!res.ok) {
      setError(res.data.error === "host_only" ? "Host access only." : "Failed to load report.");
      return;
    }
    setRows(res.data.students || []);
  }, []);

  useEffect(() => {
    const b = new URLSearchParams(window.location.search).get("batch") || "";
    setBatchId(b);
    if (user) load(b);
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
    <main className="mx-auto max-w-4xl space-y-4 p-6">
      <header className="flex items-center justify-between">
        <h1 className="text-2xl font-bold">Attendance &amp; Proctoring Report</h1>
        <Link href="/admin" className="btn-ghost">
          Admin
        </Link>
      </header>

      <div className="flex gap-2">
        <input
          className="input w-56"
          placeholder="Batch ID (e.g. BatchA)"
          value={batchId}
          onChange={(e) => setBatchId(e.target.value)}
        />
        <button className="btn-primary" onClick={() => load(batchId)}>
          Load
        </button>
      </div>
      {error && <p className="text-sm text-rose-400">{error}</p>}

      <div className="card overflow-x-auto">
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase text-slate-500">
            <tr>
              <th className="py-2">Student</th>
              <th>Sessions</th>
              <th>Total online</th>
              <th>Camera ON</th>
              <th>Camera OFF</th>
              <th>Rejoins</th>
              <th>Camera violations</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.identity} className="border-t border-slate-800">
                <td className="py-2">
                  {r.name}
                  <span className="block text-xs text-slate-500">{r.identity}</span>
                </td>
                <td>{r.sessions}</td>
                <td>{fmt(r.total_online_ms)}</td>
                <td className="text-emerald-400">{fmt(r.camera_on_ms)}</td>
                <td className="text-rose-400">{fmt(r.camera_off_ms)}</td>
                <td>{r.rejoin_count}</td>
                <td>{r.camera_violations}</td>
              </tr>
            ))}
            {rows.length === 0 && (
              <tr>
                <td colSpan={7} className="py-3 text-slate-500">
                  No sessions recorded for this batch.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-slate-500">
        Data is tracked server-side from LiveKit webhooks — students cannot alter it.
      </p>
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
