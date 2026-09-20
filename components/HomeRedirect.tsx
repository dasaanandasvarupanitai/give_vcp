"use client";

import { useEffect, useState } from "react";
import { api, idToken } from "@/lib/client-auth";

/**
 * Role-aware home: staff go straight to the dashboard; students never see a
 * login wall — if they just finished a class they get the farewell card with
 * a one-click link back to their batch on the portal.
 */
export default function HomeRedirect() {
  const [farewell, setFarewell] = useState<{ batchId: string } | null>(null);

  useEffect(() => {
    (async () => {
      let staff = false;
      const token = await idToken();
      if (token) {
        const res = await fetch(`/api/me`, { headers: { Authorization: `Bearer ${token}` } });
        const data = await res.json().catch(() => null);
        if (data?.signedIn && data.staff) staff = true;
      }
      if (staff) {
        window.location.replace("/admin");
        return;
      }
      try {
        const batchId = sessionStorage.getItem("pc_last_batch") || "";
        if (batchId) setFarewell({ batchId });
      } catch {}
    })();
  }, []);

  if (!farewell) return null;
  // Simple farewell — no links, no login.
  return (
    <div className="w-full max-w-md space-y-2 rounded-xl border border-slate-200 bg-slate-50 px-6 py-5 text-center">
      <p className="text-base font-bold text-slate-900">Hare Krishna! All glories to Srila Prabhupada!</p>
      <p className="text-sm text-slate-600">Thank You for joining the class.</p>
    </div>
  );
}
