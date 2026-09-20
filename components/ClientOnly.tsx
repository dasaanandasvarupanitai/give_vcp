"use client";

import { useEffect, useState } from "react";

/**
 * Renders children only after hydration. Children component functions are not
 * invoked during prerender, so anything touching Firebase/sessionStorage
 * stays browser-only.
 */
export default function ClientOnly({ children }: { children: React.ReactNode }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!mounted) return <div className="p-6 text-center text-slate-400">Loading…</div>;
  return <>{children}</>;
}
