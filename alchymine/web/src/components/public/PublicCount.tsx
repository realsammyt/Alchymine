"use client";

import { useEffect, useRef } from "react";
import { useAuth } from "@/lib/AuthContext";
import { countPublicEvent, type PublicEvent } from "@/lib/publicMetrics";

/** Count a displayed page once, including during Strict Mode effect replay. */
export default function PublicCount({ event, page = event }: {
  event: Extract<PublicEvent, "landing_view" | "guide_view" | "pricing_view">;
  page?: string;
}) {
  const seen = useRef<string | null>(null);
  const { user, isLoading } = useAuth();
  useEffect(() => {
    if (user || isLoading) return;
    function count() {
      if (document.visibilityState !== "visible" || seen.current === page) return;
      seen.current = page;
      countPublicEvent(event);
    }
    count();
    document.addEventListener("visibilitychange", count);
    return () => document.removeEventListener("visibilitychange", count);
  }, [event, page, user, isLoading]);
  return null;
}
