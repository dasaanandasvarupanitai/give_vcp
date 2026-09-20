import Link from "next/link";
import { Suspense } from "react";
import HomeBanner from "@/components/HomeBanner";
import HomeRedirect from "@/components/HomeRedirect";

export default function Home() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-6 bg-white p-6 text-center">
      <span className="flex h-14 w-14 items-center justify-center rounded-2xl text-lg font-bold text-white shadow-md" style={{ backgroundColor: "hsl(25 95% 53%)" }}>
        PC
      </span>
      <h1 className="text-3xl font-bold text-slate-900">Proctored Classroom</h1>
      <Suspense fallback={null}>
        <HomeBanner />
      </Suspense>
      <HomeRedirect />
      <p className="max-w-md text-slate-500">
        LiveKit virtual classroom with automated proctoring. Students join through
        their batch link — no manual login.
      </p>
      <div className="flex gap-3">
        <Link href="/join" className="btn-primary">
          Join a class
        </Link>
        <Link href="/admin" className="btn-secondary">
          Host / Admin
        </Link>
      </div>
    </main>
  );
}
