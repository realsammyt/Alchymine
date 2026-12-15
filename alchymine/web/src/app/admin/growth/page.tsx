"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { getGrowthSummary } from "@/lib/api";
import type { GrowthSummary, WaitlistInterest } from "@/lib/api";
import { PUBLIC_EVENTS, type PublicEvent } from "@/lib/publicMetrics";
import CampaignKit from "./CampaignKit";

const RANGES = [7, 30, 90] as const;
const CHANNELS = [
  "direct",
  "search",
  "partner",
  "newsletter",
  "social",
  "referral",
  "other",
];
const EVENT_LABELS: Record<PublicEvent, string> = {
  landing_view: "Landing page views",
  guide_view: "Guide views",
  pricing_view: "Pricing views",
  purpose_start: "Purpose paths started",
  plan_created: "Plans created",
  plan_download: "Plans downloaded",
  link_shared: "Links shared",
  waitlist_submit: "Waitlist form sends",
};
const INTEREST_LABELS: Record<WaitlistInterest, string> = {
  beta: "Beta",
  blueprint: "Blueprint",
  pro: "Pro",
  founding: "Founding",
};
const DAY_MS = 86_400_000;

type Row = { label: string; value: number };

// Rounding must not turn "some" into 0% or "not all" into 100%.
function percent(part: number, whole: number): string {
  const r = (part / whole) * 100;
  if (r > 0 && r < 1) return "<1%";
  if (r > 99 && r < 100) return ">99%";
  return `${Math.round(r)}%`;
}

const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const total = (rows: { count: number }[]) =>
  rows.reduce((n, r) => n + r.count, 0);

function daysBetween(start: string, end: string): string[] {
  const days: string[] = [];
  const last = Date.parse(`${end}T00:00:00Z`);
  // 400 caps a malformed range; the API allows at most 90 days.
  for (
    let t = Date.parse(`${start}T00:00:00Z`);
    t <= last && days.length < 400;
    t += DAY_MS
  ) {
    days.push(new Date(t).toISOString().slice(0, 10));
  }
  return days;
}

function Bars({ label, rows }: { label: string; rows: Row[] }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <ul aria-label={label} role="list" className="space-y-3">
      {rows.map((r) => (
        <li key={r.label}>
          <div className="flex justify-between gap-3 text-sm">
            <span className="text-text/80">{r.label}</span>
            <span className="tabular-nums text-text">
              {r.value.toLocaleString()}
            </span>
          </div>
          <div aria-hidden="true" className="mt-1 h-1.5 rounded-full bg-white/5">
            <div
              className="h-full rounded-full bg-primary/70"
              style={{ width: `${(r.value / max) * 100}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}

function Stat({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note: string;
}) {
  return (
    <div className="bg-surface border border-white/5 rounded-xl p-4">
      <dt className="text-xs uppercase tracking-wider text-text/70">{label}</dt>
      <dd className="font-display text-2xl text-text mt-1 tabular-nums">
        {value}
      </dd>
      <dd className="text-xs text-text/70 mt-1">{note}</dd>
    </div>
  );
}

function Trend({ label, days }: { label: string; days: Row[] }) {
  const sum = days.reduce((n, d) => n + d.value, 0);
  if (days.length === 0 || sum === 0) {
    return (
      <p className="text-sm text-text/70">
        No {label.toLowerCase()} reported in this window.
      </p>
    );
  }
  const peak = days.reduce((a, b) => (b.value > a.value ? b : a));
  const first = days[0].label;
  const last = days[days.length - 1].label;
  return (
    <figure className="space-y-2">
      <div
        role="img"
        aria-label={`${label} per day, ${first} to ${last}: ${sum} in total, most on ${peak.label} with ${peak.value}.`}
        className="flex items-end gap-px h-32 border-b border-white/20"
      >
        {days.map((d) => (
          <div
            key={d.label}
            className="flex-1 bg-primary/70 rounded-t-sm"
            style={{ height: `${(d.value / peak.value) * 100}%` }}
            title={`${d.label}: ${d.value}`}
          />
        ))}
      </div>
      <figcaption className="flex justify-between text-xs text-text/70">
        <span>{first}</span>
        <span>{last}</span>
      </figcaption>
      <details className="text-sm">
        <summary className="cursor-pointer py-2 text-text/80">
          Daily numbers
        </summary>
        <table className="w-full mt-2">
          <thead>
            <tr className="text-left text-xs text-text/70">
              <th scope="col" className="py-1 font-normal">
                Day (UTC)
              </th>
              <th scope="col" className="py-1 font-normal text-right">
                {label}
              </th>
            </tr>
          </thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.label} className="border-t border-white/5">
                <td className="py-1 text-text/80">{d.label}</td>
                <td className="py-1 text-right tabular-nums">{d.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}

export default function AdminGrowthPage() {
  const [range, setRange] = useState<(typeof RANGES)[number]>(30);
  const [focus, setFocus] = useState<PublicEvent | "all">("plan_created");
  const [data, setData] = useState<GrowthSummary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    getGrowthSummary(range, controller.signal)
      .then((summary) => {
        if (!controller.signal.aborted) setData(summary);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setData(null);
        setError(err instanceof Error ? err.message : "Request failed");
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [range, attempt]);

  const focusLabel = focus === "all" ? "Public events" : EVENT_LABELS[focus];

  let body: React.ReactNode;
  if (error) {
    body = (
      <div
        role="alert"
        className="bg-red-500/5 border border-red-500/20 rounded-xl p-4 text-sm text-red-300 space-y-3"
      >
        <p>Couldn&apos;t load growth numbers: {error}</p>
        <button
          type="button"
          onClick={() => setAttempt((n) => n + 1)}
          className="min-h-11 px-4 border border-red-500/30 rounded-lg hover:bg-red-500/10"
        >
          Try again
        </button>
      </div>
    );
  } else if (!data) {
    body = (
      <div className="flex justify-center py-16">
        <div
          className="w-8 h-8 rounded-full border-2 border-primary/20 border-t-primary animate-spin"
          role="status"
          aria-label="Loading growth numbers"
        />
      </div>
    );
  } else {
    const { waitlist } = data;
    const rate =
      data.registrations > 0
        ? percent(data.saved_paths, data.registrations)
        : null;
    const picked = data.events.filter(
      (e) => focus === "all" || e.event === focus,
    );
    const channels = [
      ...CHANNELS,
      ...new Set(
        data.events.map((e) => e.channel).filter((c) => !CHANNELS.includes(c)),
      ),
    ];
    const perDay = new Map<string, number>();
    for (const e of picked) perDay.set(e.day, (perDay.get(e.day) ?? 0) + e.count);

    body = (
      <>
        <section aria-labelledby="accounts-heading" className="space-y-3">
          <h2 id="accounts-heading" className="font-display text-lg text-text">
            New accounts
          </h2>
          <p className="text-sm text-text/70">
            Counted by the server: every account created in this window.
          </p>
          <dl className="grid grid-cols-2 lg:grid-cols-3 gap-3">
            <Stat
              label="Accounts created"
              value={data.registrations.toLocaleString()}
              note="All new sign-ups, invited or not."
            />
            <Stat
              label="Saved a path"
              value={data.saved_paths.toLocaleString()}
              note="Of those accounts, how many have a saved path today."
            />
            <Stat
              label="Activation"
              value={rate ?? "n/a"}
              note={
                rate === null
                  ? "No new accounts yet, so there's no rate."
                  : `${data.saved_paths} of ${data.registrations} new accounts have a saved path.`
              }
            />
          </dl>
        </section>

        <section aria-labelledby="requests-heading" className="space-y-3">
          <h2 id="requests-heading" className="font-display text-lg text-text">
            Invitation requests
          </h2>
          <p className="text-sm text-text/70">
            The charts cover {waitlist.total.toLocaleString()} requests from this window.
            They show current status and the first choice submitted for each address.
            Interest is not a purchase.
          </p>
          <div className="bg-surface border border-white/5 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-text">
              <span className="font-display text-2xl tabular-nums mr-2">
                {(waitlist.pending_backlog ?? waitlist.pending).toLocaleString()}
              </span>
              {waitlist.pending_backlog == null
                ? "waiting for an invitation from this window"
                : "waiting for an invitation across all dates"}
            </p>
            <Link
              href="/admin/waitlist?status=pending"
              className="min-h-11 inline-flex items-center px-4 text-sm bg-primary/10 text-primary border border-primary/20 rounded-lg hover:bg-primary/20"
            >
              Review the waitlist
            </Link>
          </div>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="bg-surface border border-white/5 rounded-xl p-4 space-y-3">
              <h3 className="text-sm text-text/80">Where they stand</h3>
              <Bars
                label="Requests by current status"
                rows={[
                  { label: "Pending", value: waitlist.pending },
                  { label: "Invited", value: waitlist.invited },
                  { label: "Registered", value: waitlist.registered },
                ]}
              />
            </div>
            <div className="bg-surface border border-white/5 rounded-xl p-4 space-y-3">
              <h3 className="text-sm text-text/80">What they asked for</h3>
              <Bars
                label="Requests by interest"
                rows={(
                  Object.keys(INTEREST_LABELS) as WaitlistInterest[]
                ).map((key) => ({
                  label: INTEREST_LABELS[key],
                  value: waitlist.by_interest[key] ?? 0,
                }))}
              />
            </div>
          </div>
        </section>

        <section aria-labelledby="activity-heading" className="space-y-3">
          <h2 id="activity-heading" className="font-display text-lg text-text">
            Public page activity
          </h2>
          <p className="text-sm text-text/70">
            Guest browser reports exclude opt-outs and can miss activity.
            Repeat visits count again. Guide views count individual articles.
            Opening an editable guide example also counts as a planner start.
            These are not unique people and none of them are payments. They
            won&apos;t match the server counts above, so don&apos;t divide one
            by the other.
          </p>
          <div className="grid gap-3 md:grid-cols-2">
            <div className="bg-surface border border-white/5 rounded-xl p-4 space-y-3">
              <h3 className="text-sm text-text/80">All channels</h3>
              <Bars
                label="Public events by type"
                rows={PUBLIC_EVENTS.map((name) => ({
                  label: EVENT_LABELS[name],
                  value: total(data.events.filter((e) => e.event === name)),
                }))}
              />
            </div>
            <div className="bg-surface border border-white/5 rounded-xl p-4 space-y-4">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="growth-focus" className="text-sm text-text/80">
                  Look at
                </label>
                <select
                  id="growth-focus"
                  value={focus}
                  onChange={(e) =>
                    setFocus(e.target.value as PublicEvent | "all")
                  }
                  className="min-h-11 min-w-0 max-w-full flex-1 bg-bg border border-white/40 rounded-lg px-3 text-sm text-text"
                >
                  <option value="all">All public events</option>
                  {PUBLIC_EVENTS.map((name) => (
                    <option key={name} value={name}>
                      {EVENT_LABELS[name]}
                    </option>
                  ))}
                </select>
              </div>
              <h3 className="text-sm text-text/80">By channel</h3>
              <Bars
                label={`${focusLabel} by channel`}
                rows={channels.map((c) => ({
                  label: capitalize(c),
                  value: total(picked.filter((e) => e.channel === c)),
                }))}
              />
              <h3 className="text-sm text-text/80">By day</h3>
              <Trend
                label={focusLabel}
                days={daysBetween(data.start_day, data.end_day).map((day) => ({
                  label: day,
                  value: perDay.get(day) ?? 0,
                }))}
              />
            </div>
          </div>
        </section>
      </>
    );
  }

  return (
    <div className="space-y-8 max-w-5xl" aria-busy={loading}>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl text-text font-light">Growth</h1>
          <p className="font-body text-sm text-text/70 mt-1" aria-live="polite">
            {data
              ? `${data.start_day} to ${data.end_day}, UTC, both days included${loading ? " (updating)" : ""}`
              : "Sign-ups, invitation requests and public page activity"}
          </p>
        </div>
        <div role="group" aria-label="Time window" className="flex gap-1">
          {RANGES.map((n) => (
            <button
              key={n}
              type="button"
              aria-pressed={range === n}
              onClick={() => setRange(n)}
              className={`min-h-11 px-4 text-sm rounded-lg transition-colors ${
                range === n
                  ? "bg-primary/10 text-primary"
                  : "text-text/70 hover:text-text hover:bg-white/5"
              }`}
            >
              {n} days
            </button>
          ))}
        </div>
      </div>
      <CampaignKit data={error || loading ? null : data} />
      {body}
    </div>
  );
}
