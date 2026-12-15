"use client";

import { useState } from "react";
import { countPublicEvent } from "@/lib/publicMetrics";
import { siteOrigin } from "@/lib/publicSite";
import { useAuth } from "@/lib/AuthContext";

type SharePath = "/purpose" | "/guides" | `/guides/${string}`;

export default function ShareLink({ path, label = "Share the free exercise", className = "public-link" }: {
  path: SharePath;
  label?: string;
  className?: string;
}) {
  const [status, setStatus] = useState<"ready" | "copied" | "manual">("ready");
  const { user, isLoading } = useAuth();
  // This must always share a fresh public link. Never copy location.href,
  // an invite, a private plan, or a visitor's incoming query parameters.
  const url = new URL(path, siteOrigin);
  url.search = "?via=referral";
  url.hash = "";
  async function share() {
    try {
      if (typeof navigator.share === "function") {
        await navigator.share({ title: "Alchymine", url: url.href });
        if (!user && !isLoading) countPublicEvent("link_shared");
        return;
      }
      await navigator.clipboard.writeText(url.href);
      if (!user && !isLoading) countPublicEvent("link_shared");
      setStatus("copied");
    } catch (error) {
      if ((error as Error)?.name !== "AbortError") setStatus("manual");
    }
  }
  return (
    <div className="share-public">
      <button type="button" className={className} onClick={share}>{label}</button>
      <span role="status">{status === "copied" && "Public link copied."}</span>
      {status === "manual" && <input readOnly aria-label="Public link to copy" className="block w-full min-w-0 max-w-full bg-transparent border rounded-md px-3 py-2" onFocus={e => e.target.select()} value={url.href} />}
    </div>
  );
}
