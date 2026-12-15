"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { adminGetUsage, type AdminUsage } from "@/lib/api";
import {
  centsToUsd,
  gateState,
  humanize,
  share,
  usd,
  type GateState,
} from "@/lib/adminUsage";
import PricingWhatIf from "./PricingWhatIf";
import CheckoutSandbox from "./CheckoutSandbox";

const TOP = 20;
const UNATTRIBUTED = "unattributed";

const BAR: Record<GateState, string> = {
  clear: "bg-primary/70",
  near: "bg-amber-400",
  reached: "bg-red-400",
  closed: "bg-red-400",
};

function Gauge({
  title,
  value,
  of,
  used,
  limit,
  state,
  status,
  note,
}: {
  title: string;
  value: string;
  of: string;
  used: number;
  limit: number;
  state: GateState;
  status: string;
  note: string;
}) {
  const fill = limit > 0 ? Math.min(100, (used / limit) * 100) : 100;
  return (
    <div className="bg-surface border border-white/5 rounded-xl p-4 space-y-2">
      <h3 className="text-xs uppercase tracking-wider text-text/70">{title}</h3>
      <p className="text-sm text-text">
        <span className="font-display text-2xl tabular-nums mr-2">{value}</span>
        {of}
      </p>
      <div aria-hidden="true" className="h-1.5 rounded-full bg-white/5">
        <div className={`h-full rounded-full ${BAR[state]}`} style={{ width: `${fill}%` }} />
      </div>
      <p
        className={`text-sm ${
          state === "clear" ? "text-text/80" : state === "near" ? "text-amber-400" : "text-red-300"
        }`}
      >
        {status}
      </p>
      <p className="text-xs text-text/70">{note}</p>
    </div>
  );
}

/** A table that scrolls sideways on a phone, reachable by keyboard. */
function Scroll({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div
      role="region"
      aria-label={label}
      tabIndex={0}
      className="overflow-x-auto rounded-xl border border-white/5 bg-surface focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/60"
    >
      {children}
    </div>
  );
}

const TH = "px-3 py-2 font-normal text-left whitespace-nowrap";
const THR = "px-3 py-2 font-normal text-right whitespace-nowrap";
const TD = "px-3 py-2 text-text/80";
const TDR = "px-3 py-2 text-right tabular-nums";

function Today({ today }: { today: AdminUsage["today"] }) {
  const spend = gateState(today.spend_micros, today.ceiling_micros);
  const calls = gateState(today.llm_calls, today.llm_call_ceiling);
  const resets = "New paid model calls are refused until 00:00 UTC.";
  const spendStatus = {
    closed: "The ceiling is $0.00, so every paid model call is refused.",
    reached:
      today.remaining_micros < 0
        ? `Over the ceiling by ${usd(-today.remaining_micros)}. ${resets}`
        : `At the ceiling. ${resets}`,
    near: `${usd(today.remaining_micros, "down")} left, with 80% or more used.`,
    clear: `${usd(today.remaining_micros, "down")} left.`,
  }[spend];
  const callsLeft = Math.max(0, today.llm_call_ceiling - today.llm_calls);
  const callStatus = {
    closed: "The ceiling is 0, so every paid model call is refused.",
    reached: `Ceiling met. ${resets}`,
    near: `${callsLeft.toLocaleString()} left, with 80% or more used.`,
    clear: `${callsLeft.toLocaleString()} left.`,
  }[calls];
  const estShare = share(today.estimated_record_count, today.record_count);

  return (
    <section aria-labelledby="today-heading" className="space-y-3">
      <h2 id="today-heading" className="font-display text-lg text-text">
        Today, {today.period_key} UTC
      </h2>
      <p className="text-sm text-text/70">
        These two are hard limits. Once either is met, paid model calls stop
        until the day resets at 00:00 UTC.
      </p>
      <div className="grid gap-3 md:grid-cols-3">
        <Gauge
          title="Spend vs daily ceiling"
          value={usd(today.spend_micros)}
          of={`of ${usd(today.ceiling_micros, "down")}`}
          used={today.spend_micros}
          limit={today.ceiling_micros}
          state={spend}
          status={spendStatus}
          note="Several calls in flight at once can carry the day a little past the ceiling."
        />
        <Gauge
          title="Model calls vs daily ceiling"
          value={today.llm_calls.toLocaleString()}
          of={`of ${today.llm_call_ceiling.toLocaleString()}`}
          used={today.llm_calls}
          limit={today.llm_call_ceiling}
          state={calls}
          status={callStatus}
          note="Counts every attempt, refused ones included, so it can pass the ceiling."
        />
        <div className="bg-surface border border-white/5 rounded-xl p-4 space-y-2">
          <h3 className="text-xs uppercase tracking-wider text-text/70">Estimated costs today</h3>
          {estShare === null ? (
            <p className="text-sm text-text/80">No paid calls recorded today.</p>
          ) : (
            <p className="text-sm text-text">
              <span className="font-display text-2xl tabular-nums mr-2">{estShare}</span>
              {today.estimated_record_count.toLocaleString()} of{" "}
              {today.record_count.toLocaleString()} records
            </p>
          )}
          <p className="text-xs text-text/70">
            Priced from inferred token counts because the client disconnected
            mid-stream. They&apos;re a floor, so real spend can be a little
            higher. More than a few percent is worth a look.
          </p>
        </div>
      </div>
    </section>
  );
}

function Month({ month }: { month: AdminUsage["month"] }) {
  const state = gateState(month.spend_micros, month.budget_micros);
  const pct = share(month.spend_micros, month.budget_micros);
  const advice = {
    closed: null,
    clear: null,
    near: "Advisory: 80% or more of this month's budget is spent. The server logs an alert when this line is crossed. Nothing stops automatically.",
    reached:
      month.remaining_micros < 0
        ? `Over budget by ${usd(-month.remaining_micros)}. Nothing stops automatically: the daily ceilings above are the only hard stop.`
        : "The budget is fully spent. Nothing stops automatically: the daily ceilings above are the only hard stop.",
  }[state];

  return (
    <section aria-labelledby="month-heading" className="space-y-3">
      <h2 id="month-heading" className="font-display text-lg text-text">
        This month, {month.month_key} UTC
      </h2>
      <p className="text-sm text-text/70">
        The monthly budget is advisory. Crossing it blocks nothing; the server
        logs an alert at 80% and again at 100%.
      </p>
      <div className="bg-surface border border-white/5 rounded-xl p-4 space-y-2">
        <h3 className="text-xs uppercase tracking-wider text-text/70">Spend vs monthly budget</h3>
        <p className="text-sm text-text">
          <span className="font-display text-2xl tabular-nums mr-2">
            {usd(month.spend_micros)}
          </span>
          {state === "closed"
            ? "spent, with no budget set"
            : `of ${usd(month.budget_micros, "down")}, ${pct}`}
        </p>
        {state !== "closed" && (
          <div aria-hidden="true" className="h-1.5 rounded-full bg-white/5">
            <div
              className={`h-full rounded-full ${BAR[state]}`}
              style={{ width: `${Math.min(100, (month.spend_micros / month.budget_micros) * 100)}%` }}
            />
          </div>
        )}
        <p className="text-sm text-text/80">
          {state === "closed"
            ? "No monthly budget is set, so there's no share to show."
            : month.remaining_micros > 0
              ? `${usd(month.remaining_micros, "down")} left this month.`
              : "Nothing left this month."}
        </p>
      </div>
      {advice && (
        <p
          className={`rounded-xl border p-4 text-sm ${
            state === "near"
              ? "border-amber-500/20 bg-amber-500/10 text-amber-400"
              : "border-red-500/20 bg-red-500/5 text-red-300"
          }`}
        >
          {advice}
        </p>
      )}
    </section>
  );
}

function Breakdown({ data }: { data: AdminUsage }) {
  const [win, setWin] = useState<"today" | "month">("today");
  const surfaces = data.by_surface[win];
  const models = data.by_model[win];
  const winLabel = win === "today" ? "today" : "this month";
  return (
    <section aria-labelledby="breakdown-heading" className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <h2 id="breakdown-heading" className="font-display text-lg text-text">
          Where it went
        </h2>
        <div role="group" aria-label="Breakdown window" className="flex gap-1">
          {(["today", "month"] as const).map((w) => (
            <button
              key={w}
              type="button"
              aria-pressed={win === w}
              onClick={() => setWin(w)}
              className={`min-h-11 px-4 text-sm rounded-lg transition-colors ${
                win === w
                  ? "bg-primary/10 text-primary"
                  : "text-text/70 hover:text-text hover:bg-white/5"
              }`}
            >
              {w === "today" ? "Today" : "This month"}
            </button>
          ))}
        </div>
      </div>

      <h3 className="text-sm text-text/80">By surface, {winLabel}</h3>
      <Scroll label={`Spend by surface, ${winLabel}`}>
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-text/70">
              <th scope="col" className={TH}>Surface</th>
              <th scope="col" className={THR}>Calls</th>
              <th scope="col" className={THR}>Spend</th>
            </tr>
          </thead>
          <tbody>
            {surfaces.map((row) => (
              <tr key={row.surface} className="border-t border-white/5">
                <th scope="row" className={`${TD} font-normal text-left`}>
                  {humanize(row.surface)}
                </th>
                <td className={TDR}>{row.calls.toLocaleString()}</td>
                <td className={TDR}>{usd(row.cost_micros)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Scroll>
      {surfaces.some((r) => r.surface === UNATTRIBUTED) && (
        <p className="text-xs text-text/70">
          Unattributed is spend recorded without an account. It gets its own row
          so it isn&apos;t hidden inside another surface.
        </p>
      )}

      <h3 className="text-sm text-text/80 pt-2">By model, {winLabel}</h3>
      {models.length === 0 ? (
        <p className="text-sm text-text/70">No model calls {winLabel}.</p>
      ) : (
        <Scroll label={`Spend by model, ${winLabel}`}>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-xs text-text/70">
                <th scope="col" className={TH}>Model</th>
                <th scope="col" className={THR}>Calls</th>
                <th scope="col" className={THR}>Input tokens</th>
                <th scope="col" className={THR}>Output tokens</th>
                <th scope="col" className={THR}>Cache reads</th>
                <th scope="col" className={THR}>Cache writes</th>
                <th scope="col" className={THR}>Spend</th>
              </tr>
            </thead>
            <tbody>
              {models.map((row) => (
                <tr key={row.model} className="border-t border-white/5">
                  <th scope="row" className={`${TD} font-normal font-mono text-xs text-left whitespace-nowrap`}>
                    {row.model}
                  </th>
                  <td className={TDR}>{row.calls.toLocaleString()}</td>
                  <td className={TDR}>{row.input_tokens.toLocaleString()}</td>
                  <td className={TDR}>{row.output_tokens.toLocaleString()}</td>
                  <td className={TDR}>{row.cache_read_input_tokens.toLocaleString()}</td>
                  <td className={TDR}>{row.cache_creation_input_tokens.toLocaleString()}</td>
                  <td className={TDR}>{usd(row.cost_micros)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Scroll>
      )}
    </section>
  );
}

function TopUsers({ users }: { users: AdminUsage["top_users"] }) {
  const [shown, setShown] = useState(false);
  return (
    <section aria-labelledby="top-heading" className="space-y-3">
      <h2 id="top-heading" className="font-display text-lg text-text">
        Costliest accounts this month
      </h2>
      <p className="text-sm text-text/70">
        Up to {TOP} accounts by month-to-date spend, against the allowance their
        plan funds. Unattributed spend isn&apos;t here; it&apos;s under Where it
        went. Email addresses stay hidden until you choose to show them.
      </p>
      {users.length === 0 ? (
        <p className="text-sm text-text/70">No account has spend this month.</p>
      ) : (
        <>
          <button
            type="button"
            aria-expanded={shown}
            aria-controls="top-users"
            onClick={() => setShown((s) => !s)}
            className="min-h-11 px-4 text-sm bg-primary/10 text-primary border border-primary/20 rounded-lg hover:bg-primary/20"
          >
            {shown
              ? "Hide accounts"
              : `Show ${users.length} ${users.length === 1 ? "account" : "accounts"} and their emails`}
          </button>
          {/* Unmounted, not just hidden, so addresses aren't in the page until asked for. */}
          {shown && (
            <div id="top-users">
              <Scroll label="Accounts by spend">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-xs text-text/70">
                      <th scope="col" className={TH}>Account</th>
                      <th scope="col" className={TH}>Plan</th>
                      <th scope="col" className={THR}>Calls</th>
                      <th scope="col" className={THR}>Spend</th>
                      <th scope="col" className={THR}>Allowance</th>
                      <th scope="col" className={THR}>Used</th>
                    </tr>
                  </thead>
                  <tbody>
                    {users.map((u) => {
                      const used = share(u.cost_micros, u.allowance_cents * 10_000);
                      const over = u.allowance_cents > 0 && u.cost_micros >= u.allowance_cents * 10_000;
                      return (
                        <tr key={u.user_id} className="border-t border-white/5">
                          <th scope="row" className={`${TD} font-normal text-left`}>
                            <Link
                              href={`/admin/users/${u.user_id}`}
                              className="text-primary hover:underline break-all"
                            >
                              {u.email ?? u.user_id}
                            </Link>
                          </th>
                          <td className={TD}>{humanize(u.plan)}</td>
                          <td className={TDR}>{u.calls.toLocaleString()}</td>
                          <td className={TDR}>{usd(u.cost_micros)}</td>
                          <td className={TDR}>
                            {u.allowance_cents > 0 ? centsToUsd(u.allowance_cents) : "None"}
                          </td>
                          <td className={`${TDR} ${over ? "text-red-300" : ""}`}>
                            {used === null ? "n/a" : over ? `${used}, reached` : used}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </Scroll>
            </div>
          )}
        </>
      )}
    </section>
  );
}

function CostsPerAccount({ data }: { data: NonNullable<AdminUsage["recent_costs"]> }) {
  return (
    <section aria-labelledby="recent-costs" className="space-y-3">
      <h2 className="font-display text-xl text-text" id="recent-costs">Cost per active account</h2>
      <p className="text-sm text-text/80">
        {data.start_day} to {data.end_day}, the last 28 complete UTC days.
        Each account with a metered call counts once, including estimated costs.
      </p>
      {data.active_accounts > 0 && data.median_micros !== null && data.p95_micros !== null ? (
        <dl className="grid gap-3 sm:grid-cols-3">
          {[
            ["Accounts with usage", data.active_accounts.toLocaleString()],
            ["Median cost", usd(data.median_micros)],
            ["95th percentile cost", usd(data.p95_micros)],
          ].map(([label, value]) => (
            <div key={label} className="rounded-xl bg-surface p-4 border border-white/10">
              <dt className="text-sm text-text/80">{label}</dt>
              <dd className="text-text text-2xl tabular-nums break-words">{value}</dd>
            </div>
          ))}
        </dl>
      ) : <p className="text-text">No account costs recorded in this window.</p>}
      <p className="text-sm text-text/80">
        {data.days_with_records} of 28 days have records. {data.estimated_records} of {data.records} calls were estimated.
        {" "}{usd(data.unattributed_micros)} without an account was excluded from these percentiles.
      </p>
      {data.active_accounts > 0 && (
        <p className="text-sm text-text/80">
          {data.active_accounts < 20
            ? "With fewer than 20 accounts, the 95th percentile equals the highest cost. Gather more observations before pricing."
            : "At least 95% of accounts with usage cost no more than the 95th percentile. Try that amount as a high-cost scenario below."}
          {" "}This covers metered calls across plans. Add other costs separately.
        </p>
      )}
    </section>
  );
}

export default function AdminUsagePage() {
  const [data, setData] = useState<AdminUsage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    adminGetUsage(TOP, controller.signal)
      .then((usage) => {
        if (!controller.signal.aborted) setData(usage);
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
  }, [attempt]);

  let body: React.ReactNode;
  if (error) {
    body = (
      <div
        role="alert"
        className="bg-red-500/5 border border-red-500/20 rounded-xl p-4 text-sm text-red-300 space-y-3"
      >
        <p>Couldn&apos;t load usage: {error}</p>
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
          aria-label="Loading usage"
        />
      </div>
    );
  } else {
    body = (
      <>
        <Today today={data.today} />
        <Month month={data.month} />
        {data.recent_costs && <CostsPerAccount data={data.recent_costs} />}
        <Breakdown data={data} />
        <TopUsers users={data.top_users} />
      </>
    );
  }

  return (
    <div className="space-y-8 max-w-5xl">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl text-text font-light">Usage and spend</h1>
          <p className="font-body text-sm text-text/70 mt-1" aria-live="polite">
            {data
              ? `As of ${data.as_of.slice(0, 16).replace("T", " ")} UTC${loading ? " (updating)" : ""}. It only updates when you refresh.`
              : "What paid model calls cost, and how close the limits are"}
          </p>
        </div>
        {data && (
          <button
            type="button"
            onClick={() => setAttempt((n) => n + 1)}
            disabled={loading}
            className="min-h-11 px-4 text-sm text-text/80 border border-white/10 rounded-lg hover:bg-white/5 disabled:opacity-50"
          >
            Refresh
          </button>
        )}
      </div>
      <div className="space-y-8" aria-busy={loading}>
        {body}
      </div>
      <PricingWhatIf />
      <CheckoutSandbox />
    </div>
  );
}
