"use client";

import { usePathname } from "next/navigation";
import Link from "next/link";
import StepIndicator from "@/components/shared/StepIndicator";

const STEPS = [
  { label: "Optional profile", path: "/discover/intake" },
  { label: "Free summary", path: "/discover/assessment" },
  { label: "Generating", path: "/discover/generating" },
  { label: "Report", path: "/discover/report" },
];

function getCurrentStep(pathname: string): number {
  if (pathname.includes("/report")) return 3;
  if (pathname.includes("/generating")) return 2;
  if (pathname.includes("/assessment")) return 1;
  return 0;
}

export default function DiscoverLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const currentStep = getCurrentStep(pathname);

  if (pathname === "/discover") return <>{children}</>;

  return (
    <div className="min-h-screen flex flex-col grain-overlay bg-atmosphere">
      {currentStep < 2 ? (
        <header className="border-b border-white/10">
          <div className="max-w-5xl mx-auto px-4 sm:px-6 py-1 flex items-center justify-between">
            <Link
              href="/"
              className="inline-flex items-center min-h-11 font-display text-xl font-light tracking-wide text-gradient-gold"
            >
              Alchymine
            </Link>
            <Link
              href="/dashboard"
              className="inline-flex min-h-11 items-center text-sm text-text/80 underline underline-offset-4"
            >
              Dashboard
            </Link>
          </div>
        </header>
      ) : (
        <div className="py-4">
          <StepIndicator steps={STEPS.slice(2)} currentStep={currentStep - 2} />
        </div>
      )}

      {/* Page content */}
      <main id="main-content" className="flex-1 flex flex-col">
        {children}
      </main>
    </div>
  );
}
