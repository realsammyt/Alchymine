"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { deviceCopy } from "@/lib/purposeStorage";
import { useAuth } from "@/lib/AuthContext";
import { getPurposeSummary } from "@/lib/api";
import { localDayKey, parseDayKey, anchorDayLabel } from "@/lib/localDay";
import { useApi } from "@/lib/useApi";
import { NavIcon } from "@/components/shared/Icons";

export default function PurposeCard({ surface }: { surface: "dashboard" | "practice" | "journey" }) {
  const { user } = useAuth();
  const { data, loading, error: loadError } = useApi(user ? getPurposeSummary : null, [user?.id]);
  const error = !!loadError || (!!data && data.user_id !== user?.id);
  const latest = data?.user_id === user?.id ? data?.current : null;
  const dashboard = surface === "dashboard";
  const [hasGuest, setHasGuest] = useState(false);
  useEffect(() => {
    setHasGuest(dashboard && !latest && deviceCopy() !== null);
  }, [dashboard, latest, user?.id]);
  if (!user || loading || (!dashboard && (!latest || error))) return null;

  const today = localDayKey();
  const closed = !!latest?.decision;
  const due = !!latest && !closed && latest.review_day <= today;
  const logged = latest?.last_checkin_day === today;
  const label = error ? "Open purpose path" : !latest ? (hasGuest ? "Review browser copy" : "Find a direction")
    : closed ? "Revisit your review" : due ? "Review experiment"
    : logged || surface === "journey" ? "See your plan" : "Check in";
  const target = !latest || closed || error ? "/purpose" : due ? "/purpose#review"
    : logged || surface === "journey" ? "/purpose" : "/purpose#check-in";

  return (
    <section aria-label="Purpose path" className="rounded-2xl border border-[#50627b] bg-[#0e192a] p-5 sm:p-7 [overflow-wrap:anywhere]">
      <div className="flex flex-wrap items-center justify-between gap-x-5 gap-y-3">
        <div className="min-w-0 flex-1 basis-64">
          <h2 className="font-display text-2xl font-medium text-[#f0c679] flex items-center gap-2">
            <NavIcon icon="compass" className="w-5 h-5 shrink-0" />
            {latest && !error ? "Your purpose path" : "What matters to you?"}
          </h2>
          <p className="mt-2 text-base leading-relaxed">
            {error ? "Your plan preview is unavailable. Open your path to try again."
              : !latest && hasGuest ? "There’s a guest path in this browser. You can preview it before choosing whether to save it to your account."
              : !latest ? "Choose a direction and try one small action this week. You can begin without an assessment."
              : closed || surface === "journey" ? latest.direction : latest.action}
          </p>
          {latest && !error && (
            <p className="mt-2 text-sm text-[#b9c6d4]">
              {closed ? "Experiment reviewed. Choose what to explore next."
                : due ? "Ready to look back whenever you are."
                : (logged ? "Checked in today" : latest.cue) + " · Review on " + anchorDayLabel(parseDayKey(latest.review_day))}
            </p>
          )}
        </div>
        <Link href={target} className="inline-flex min-h-[44px] items-center justify-center rounded-full bg-[#f0c679] text-[#080f1c] text-base font-medium px-5 py-2 hover:bg-[#ffdda0] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-primary-light">
          {label}
        </Link>
      </div>
    </section>
  );
}
