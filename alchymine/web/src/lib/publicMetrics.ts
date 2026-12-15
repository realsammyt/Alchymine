/** Public funnel totals only. Do not add fields from profiles, forms or URLs. */
export const PUBLIC_EVENTS = [
  "landing_view", "guide_view", "pricing_view", "purpose_start",
  "plan_created", "plan_download", "link_shared", "waitlist_submit",
] as const;
export type PublicEvent = typeof PUBLIC_EVENTS[number];

const CHANNELS = ["direct", "search", "newsletter", "partner", "social", "referral", "other"] as const;
type Channel = typeof CHANNELS[number];

const OPT_OUT = "alchymine.public-counts.off";
const endpoint = (process.env.NEXT_PUBLIC_API_URL ?? "") + "/api/v1/growth/event";

// This category lasts only for the current page and client-side route changes.
// Never put the URL, referrer, query string or a visitor identifier in storage.
let arrival: Channel | undefined;
let optOutInMemory = false;

export function channelFor(search: string, referrer: string, origin: string): Channel {
  const params = new URLSearchParams(search);
  const source = (params.get("via") ?? params.get("utm_source"))?.toLowerCase();
  if (source && CHANNELS.some(value => source === value)) return source as Channel;
  if (source) return "other";
  if (!referrer) return "direct";
  try {
    const referring = new URL(referrer);
    if (referring.origin === origin) return "direct";
    if (/(^|\.)(google\.(com|ca|co\.uk)|bing\.com|duckduckgo\.com|search\.yahoo\.com)$/.test(referring.hostname)) return "search";
    if (/(^|\.)(instagram\.com|linkedin\.com|facebook\.com|reddit\.com|bsky\.app|x\.com|t\.co)$/.test(referring.hostname)) return "social";
    return "referral";
  } catch {
    return "other";
  }
}

export function privacySignal() {
  if (typeof navigator === "undefined") return true;
  return navigator.doNotTrack === "1" ||
    (navigator as Navigator & { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
}

export function countsEnabled(): boolean {
  if (privacySignal() || optOutInMemory) return false;
  try {
    return window.localStorage.getItem(OPT_OUT) !== "1";
  } catch {
    return false;
  }
}

export function setCountsEnabled(enabled: boolean): boolean {
  arrival = undefined;
  try {
    if (enabled) window.localStorage.removeItem(OPT_OUT);
    else window.localStorage.setItem(OPT_OUT, "1");
    // A successful write lets this tab follow future changes in other tabs.
    optOutInMemory = false;
    return true;
  } catch {
    optOutInMemory = true;
    return false;
  }
}

/** A direct entry to the planner has no page-view event. Remember just the
 * broad channel so a later action after a client-side route change keeps it. */
export function capturePublicArrival(): void {
  if (typeof window !== "undefined" && countsEnabled()) {
    arrival ??= channelFor(location.search, document.referrer, location.origin);
  }
}

export function countPublicEvent(event: PublicEvent): void {
  if (typeof window === "undefined" || typeof fetch !== "function" ||
      !PUBLIC_EVENTS.includes(event) || !countsEnabled()) return;
  try {
    arrival ??= channelFor(location.search, document.referrer, location.origin);
    // Never block a task, use the authenticated client or retry on failure.
    void fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, channel: arrival }),
      credentials: "omit",
      referrerPolicy: "no-referrer",
      mode: "cors",
      cache: "no-store",
      keepalive: true,
    }).catch(() => undefined);
  } catch {
    // Counting is best effort even if an extension blocks fetch.
  }
}
