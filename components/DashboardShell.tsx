"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { signOutUser } from "@/lib/client-auth";
import { IconBarChart, IconDashboard, IconLogOut, IconMenu, IconX } from "./Icons";

interface DashboardShellProps {
  title: string;
  subtitle?: string;
  userEmail: string;
  userName?: string | null;
  liveCount?: number;
  actions?: React.ReactNode;
  children: React.ReactNode;
}

const initialsOf = (name?: string | null, email?: string) => {
  const src = (name || email || "T").trim();
  const parts = src.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) return (parts[0][0] + parts[1][0]).toUpperCase();
  return src.slice(0, 2).toUpperCase();
};

/**
 * Shared warm-cream Teacher Dashboard shell:
 *  - Fixed left sidebar on desktop, slide-over drawer on mobile
 *  - Navigation (Dashboard, Reports) lives in the sidebar, never the top navbar
 *  - Bottom user card + Logout button
 */
export default function DashboardShell({
  title,
  subtitle,
  userEmail,
  userName,
  liveCount,
  actions,
  children,
}: DashboardShellProps) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [loggingOut, setLoggingOut] = useState(false);

  const navItems = [
    { href: "/admin", label: "Dashboard", icon: IconDashboard },
    { href: "/reports", label: "Reports", icon: IconBarChart },
  ];

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await signOutUser();
    } finally {
      setLoggingOut(false);
    }
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[#FFFDF9] text-[#2C241B]">
      {/* Brand header */}
      <div className="flex items-center gap-3 border-b border-[#EAE2D3] px-5 py-4">
        <img
          src="/logo.png"
          alt="Gauravani Institute"
          className="h-9 w-9 shrink-0 rounded-xl border border-[#EAE2D3] object-cover shadow-sm"
        />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold tracking-tight text-[#2C241B]">
            Gauravani Institute
          </p>
          <p className="text-[11px] font-medium text-[#8A7D6B]">Teacher Console</p>
        </div>
        <button
          type="button"
          className="rounded-lg p-1.5 text-[#7A6E5D] hover:bg-[#F3ECE0] lg:hidden"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
        >
          <IconX className="h-4 w-4" />
        </button>
      </div>

      {/* Navigation */}
      <nav className="flex-1 space-y-1 px-3 py-4">
        <p className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-[#9A8D7A]">
          Workspace
        </p>
        {navItems.map((item) => {
          const active = pathname === item.href || pathname?.startsWith(`${item.href}/`);
          const Icon = item.icon;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileOpen(false)}
              className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-sm font-medium transition ${
                active
                  ? "bg-[#EFE6D5] text-[#2C241B] shadow-sm ring-1 ring-[#E2D5BE]"
                  : "text-[#6E6252] hover:bg-[#F6F0E6] hover:text-[#2C241B]"
              }`}
            >
              <Icon
                className={`h-4 w-4 shrink-0 ${active ? "text-[#2C241B]" : "text-[#8C7E6A]"}`}
              />
              <span className="flex-1">{item.label}</span>
              {item.href === "/admin" && typeof liveCount === "number" && liveCount > 0 && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[10px] font-semibold text-emerald-700 ring-1 ring-emerald-200">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  {liveCount}
                </span>
              )}
            </Link>
          );
        })}
      </nav>

      {/* Account + Logout */}
      <div className="border-t border-[#EAE2D3] p-3">
        <div className="mb-2 flex items-center gap-2.5 rounded-xl bg-[#F8F3EA] px-3 py-2.5 ring-1 ring-[#EAE2D3]">
          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#2C241B] text-xs font-semibold text-[#FAF7F2]">
            {initialsOf(userName, userEmail)}
          </div>
          <div className="min-w-0 flex-1">
            {userName && (
              <p className="truncate text-xs font-semibold text-[#2C241B]">{userName}</p>
            )}
            <p className="truncate text-[11px] text-[#7A6E5D]" title={userEmail}>
              {userEmail}
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={handleLogout}
          disabled={loggingOut}
          className="flex w-full items-center justify-center gap-2 rounded-xl border border-[#E2D6C3] bg-white px-3 py-2 text-xs font-semibold text-[#5C4E3C] transition hover:border-[#D4C3A8] hover:bg-[#F5EFE4] hover:text-[#2C241B] disabled:opacity-50"
        >
          <IconLogOut className="h-3.5 w-3.5" />
          {loggingOut ? "Signing out…" : "Log out"}
        </button>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen bg-[#FAF7F2] text-[#2C241B] lg:flex">
      {/* Desktop sidebar */}
      <aside className="hidden w-64 shrink-0 border-r border-[#EAE2D3] lg:sticky lg:top-0 lg:block lg:h-screen">
        {sidebarContent}
      </aside>

      {/* Mobile drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-[#2C241B]/25 backdrop-blur-sm"
            onClick={() => setMobileOpen(false)}
          />
          <aside className="relative z-10 h-full w-64 border-r border-[#EAE2D3] shadow-xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main workspace */}
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-20 border-b border-[#EAE2D3] bg-[#FAF7F2]/90 backdrop-blur">
          <div className="mx-auto flex max-w-6xl items-center gap-3 px-4 py-3.5 sm:px-8">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="inline-flex h-9 w-9 items-center justify-center rounded-xl border border-[#E2D6C3] bg-white text-[#5C4E3C] hover:bg-[#F5EFE4] lg:hidden"
              aria-label="Open navigation"
            >
              <IconMenu className="h-4 w-4" />
            </button>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-base font-semibold tracking-tight text-[#2C241B] sm:text-lg">
                {title}
              </h1>
              {subtitle && (
                <p className="hidden truncate text-xs text-[#7A6E5D] sm:block">{subtitle}</p>
              )}
            </div>
            {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
          </div>
        </header>

        <main className="mx-auto w-full max-w-6xl flex-1 space-y-6 px-4 py-6 sm:px-8 sm:py-8">
          {children}
        </main>
      </div>
    </div>
  );
}
