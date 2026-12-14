"use client";

import { useState } from "react";
import Link from "next/link";
import { useAuth } from "@/lib/AuthContext";
import { usePathname } from "next/navigation";
import AdminRoute from "@/components/shared/AdminRoute";

const ADMIN_NAV = [
  { name: "Dashboard", href: "/admin/dashboard", icon: "chart" },
  { name: "Growth", href: "/admin/growth", icon: "trend" },
  { name: "Usage", href: "/admin/usage", icon: "gauge" },
  { name: "Users", href: "/admin/users", icon: "users" },
  { name: "Invite Codes", href: "/admin/invite-codes", icon: "key" },
  { name: "Waitlist", href: "/admin/waitlist", icon: "mail" },
  { name: "Feedback", href: "/admin/feedback", icon: "chat" },
];

function AdminIcon({
  icon,
  className = "",
}: {
  icon: string;
  className?: string;
}) {
  const base = `w-5 h-5 ${className}`;
  switch (icon) {
    case "chart":
      return (
        <svg
          className={base}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <line x1="18" y1="20" x2="18" y2="10" />
          <line x1="12" y1="20" x2="12" y2="4" />
          <line x1="6" y1="20" x2="6" y2="14" />
        </svg>
      );
    case "trend":
      return (
        <svg
          className={base}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m22 7-8.5 8.5-5-5L2 17" />
          <path d="M16 7h6v6" />
        </svg>
      );
    case "gauge":
      return (
        <svg
          className={base}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m12 14 4-4" />
          <path d="M3.34 19a10 10 0 1 1 17.32 0" />
        </svg>
      );
    case "users":
      return (
        <svg
          className={base}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2" />
          <circle cx="9" cy="7" r="4" />
          <path d="M22 21v-2a4 4 0 0 0-3-3.87" />
          <path d="M16 3.13a4 4 0 0 1 0 7.75" />
        </svg>
      );
    case "key":
      return (
        <svg
          className={base}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="m21 2-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0 3 3L22 7l-3-3m-3.5 3.5L19 4" />
        </svg>
      );
    case "mail":
      return (
        <svg
          className={base}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <rect width="20" height="16" x="2" y="4" rx="2" />
          <path d="m22 7-8.97 5.7a1.94 1.94 0 0 1-2.06 0L2 7" />
        </svg>
      );
    case "chat":
      return (
        <svg
          className={base}
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
        </svg>
      );
    default:
      return null;
  }
}

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const { logout } = useAuth();
  const [leaving, setLeaving] = useState(false);

  async function signOut() {
    if (leaving) return;
    setLeaving(true);
    try {
      // AdminRoute redirects once the session clears. AuthContext handles a
      // failed cookie clear and provides the same retry as the member area.
      await logout();
    } finally {
      setLeaving(false);
    }
  }

  return (
    <AdminRoute>
      <div className="min-h-screen">
        <header className="bg-surface border-b border-white/10 lg:fixed lg:inset-y-0 lg:left-0 lg:w-60 lg:flex lg:flex-col lg:border-b-0 lg:border-r lg:overflow-y-auto">
          <div className="flex items-center justify-between gap-3 px-4 py-2 lg:block lg:p-5">
            <Link
              href="/admin/dashboard"
              className="inline-flex items-baseline min-h-11 gap-2 py-2 font-display text-xl text-primary"
            >
              Alchymine
              <span className="font-body text-xs text-text/75">Admin</span>
            </Link>
            <Link
              href="/dashboard"
              className="inline-flex items-center min-h-11 text-sm text-text/80 hover:text-primary underline underline-offset-4"
            >
              Back to app
            </Link>
          </div>
          <nav aria-label="Admin" className="border-t border-white/10 px-2 pt-2 lg:py-4 lg:px-3 lg:flex-1">
            <ul className="flex flex-wrap gap-x-1 lg:flex-col lg:gap-y-1">
              {ADMIN_NAV.map((item) => {
                const active = pathname === item.href || pathname.startsWith(item.href + "/");
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      aria-current={active ? "page" : undefined}
                      className={`flex items-center min-h-11 gap-3 px-2 lg:px-3 rounded-lg text-sm transition-colors ${
                        active
                          ? "bg-primary/10 text-primary"
                          : "text-text/80 hover:text-text hover:bg-white/5"
                      }`}
                    >
                      <AdminIcon icon={item.icon} className="hidden lg:block" />
                      {item.name}
                    </Link>
                  </li>
                );
              })}
              <li className="lg:mt-5 lg:pt-3 lg:border-t lg:border-white/10">
                <button
                  type="button"
                  className="min-h-11 px-2 lg:px-3 text-sm text-text/80 hover:text-primary disabled:opacity-60"
                  disabled={leaving}
                  onClick={signOut}
                >
                  {leaving ? "Signing out…" : "Sign out"}
                </button>
              </li>
            </ul>
          </nav>
        </header>
        <main
          id="main-content"
          tabIndex={-1}
          className="min-w-0 lg:ml-60 p-4 sm:p-6 lg:p-8 pb-[calc(2rem+env(safe-area-inset-bottom))]"
        >
          {children}
        </main>
      </div>
    </AdminRoute>
  );
}
