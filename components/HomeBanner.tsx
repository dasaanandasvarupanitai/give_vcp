"use client";

import { useSearchParams } from "next/navigation";

/** Post-class notice on the home page ("You left" / "Class ended"). */
export default function HomeBanner() {
  const sp = useSearchParams();
  if (sp.get("ended")) {
    return (
      <div className="rounded-xl border border-green-200 bg-green-50 px-5 py-3 text-sm font-medium text-green-700">
        Class has ended for everyone.
      </div>
    );
  }
  if (sp.get("left")) {
    return (
      <div className="rounded-xl border border-slate-200 bg-slate-50 px-5 py-3 text-sm font-medium text-slate-600">
        You left the class.
      </div>
    );
  }
  return null;
}
