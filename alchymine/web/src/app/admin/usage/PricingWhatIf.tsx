"use client";

import { useState } from "react";
import {
  breakEven,
  centsToUsd,
  COST_LINES,
  monthlyScenario,
  parseDollars,
  PLANS,
  share,
  type BreakEven,
  type CostId,
  type PlanId,
} from "@/lib/adminUsage";

type Costs = Record<PlanId, Record<CostId, string>>;

const blankCosts = () =>
  Object.fromEntries(
    PLANS.map((p) => [p.id, Object.fromEntries(COST_LINES.map((l) => [l.id, ""]))]),
  ) as Costs;

function Money({
  id,
  label,
  value,
  onChange,
  describedBy,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (v: string) => void;
  describedBy?: string;
}) {
  const invalid = parseDollars(value) === null;
  const errorId = `${id}-error`;
  return (
    <div>
      <label htmlFor={id} className="block text-sm text-text/80">
        {label}
        <span className="sr-only">, in dollars</span>
      </label>
      <div className="mt-1 flex items-center gap-2">
        <span aria-hidden="true" className="text-text/70">
          $
        </span>
        <input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          placeholder="0.00"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={invalid || undefined}
          aria-describedby={
            [describedBy, invalid ? errorId : null].filter(Boolean).join(" ") || undefined
          }
          className={`min-h-11 w-full bg-bg border rounded-lg px-3 text-sm text-text tabular-nums ${
            invalid ? "border-red-400" : "border-white/10"
          }`}
        />
      </div>
      {invalid && (
        <p id={errorId} className="mt-1 text-xs text-red-300">
          Use a plain amount like 1.25
        </p>
      )}
    </div>
  );
}

function breakEvenText(b: BreakEven, contributionCents: number, months: number): string {
  switch (b.kind) {
    case "loss":
      return `Never. Each sale loses ${centsToUsd(-contributionCents)}, so more sales only widen the loss.`;
    case "nothing-left":
      return "Never. Each sale only covers its own costs, so nothing is left for overhead.";
    case "flat":
      return "Each sale exactly covers its own costs. With no overhead there's nothing to break even on, and no profit either.";
    case "first-sale":
      return `With no overhead, each sale adds ${centsToUsd(contributionCents)} from the first payment.`;
    case "sales": {
      const sales = `${b.perMonth.toLocaleString()} ${b.perMonth === 1 ? "sale" : "sales"} a month`;
      return months > 1
        ? `${sales}, or ${b.spread.toLocaleString()} subscribers active at once if each payment is spread over its ${months} months.`
        : `${sales}.`;
    }
  }
}

function Projection({
  plan,
  contribution,
  acquisition,
  overhead,
  target,
  payments,
  onPayments,
}: {
  plan: PlanId;
  contribution: number;
  acquisition: number;
  overhead: number;
  target: number;
  payments: string;
  onPayments: (value: string) => void;
}) {
  const scenario = monthlyScenario({ payments, contribution, acquisition, overhead, target });
  const invalid = payments.trim() !== "" && !scenario;
  const errorId = `scenario-error-${plan}`;
  return (
    <div className="border-t border-white/15 pt-3 space-y-3 text-sm">
      <label className="block text-text/80">
        Payments this month (optional)
        <input
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={payments}
          onChange={(event) => onPayments(event.target.value)}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? errorId : undefined}
          className="mt-1 min-h-11 w-full bg-bg border border-white/40 rounded-lg px-3 tabular-nums"
        />
      </label>
      {invalid && (
        <p className="text-red-300" id={errorId}>
          Enter a positive whole number up to 9,999,999. Reduce the amounts if the total is too
          large.
        </p>
      )}
      {scenario && (
        <div className="space-y-2 [overflow-wrap:anywhere]">
          <p>
            After all entered costs and overhead, this month would leave{" "}
            <strong>{centsToUsd(scenario.afterCosts)}</strong> before tax.
          </p>
          {scenario.shortfall > 0 ? (
            <p className="text-amber-200">
              Even at $0 acquisition cost, this falls {centsToUsd(scenario.shortfall)} short of your
              monthly goal.
            </p>
          ) : (
            <p>
              To meet the monthly goal, spend at most{" "}
              <strong>{centsToUsd(scenario.maxAcquisition)}</strong> on acquisition per payment.
              This replaces the acquisition amount above.
            </p>
          )}
        </div>
      )}
    </div>
  );
}

export default function PricingWhatIf() {
  const [overhead, setOverhead] = useState("");
  const [target, setTarget] = useState("");
  const [costs, setCosts] = useState<Costs>(blankCosts);
  const [volume, setVolume] = useState<Partial<Record<PlanId, string>>>({});
  const overheadCents = parseDollars(overhead);
  const targetCents = parseDollars(target);

  return (
    <section
      aria-labelledby="whatif-heading"
      className="border border-dashed border-white/15 rounded-2xl p-4 sm:p-6 space-y-5"
    >
      <div className="space-y-2">
        <p className="text-xs uppercase tracking-wider text-text/70">Sandbox</p>
        <h2 id="whatif-heading" className="font-display text-lg text-text">
          What if we sold at the proposed prices?
        </h2>
        <p className="text-sm text-text/70">
          Test one offer at a time in USD. Enter each cost, including 0 for any that don&apos;t
          apply. This calculator leaves measured spending alone. Your numbers stay in this tab and
          disappear on reload.
        </p>
      </div>

      <div className="grid sm:grid-cols-2 gap-4">
        <div>
          <Money
            id="whatif-overhead"
            label="Fixed overhead per month"
            value={overhead}
            onChange={setOverhead}
            describedBy="whatif-overhead-meaning"
          />
          <p id="whatif-overhead-meaning" className="mt-1 text-xs text-text/70">
            Costs that don&apos;t change with sales, like hosting and tools.
          </p>
        </div>
        <div>
          <Money
            id="whatif-target"
            label="Monthly surplus goal before tax (optional)"
            value={target}
            onChange={setTarget}
            describedBy="whatif-target-meaning"
          />
          <p id="whatif-target-meaning" className="mt-1 text-xs text-text/70">
            Leave this goal blank to test break-even. Enter a monthly payment count below to see an
            acquisition budget.
          </p>
        </div>
      </div>

      <dl className="grid gap-2 text-xs text-text/70 sm:grid-cols-2">
        {COST_LINES.map((line) => (
          <div key={line.id}>
            <dt className="inline text-text/80">{line.label}: </dt>
            <dd id={`whatif-meaning-${line.id}`} className="inline">
              {line.meaning}
            </dd>
          </div>
        ))}
      </dl>

      <div className="grid gap-3 lg:grid-cols-3">
        {PLANS.map((plan) => {
          const parsed = COST_LINES.map((l) => parseDollars(costs[plan.id][l.id]));
          const valid = parsed.every((c) => c !== null);
          const filled = COST_LINES.every((l) => costs[plan.id][l.id].trim() !== "");
          const variable = parsed.reduce<number>((n, c) => n + (c ?? 0), 0);
          const contribution = plan.priceCents - variable;
          const margin =
            contribution >= 0
              ? share(contribution, plan.priceCents)
              : `−${share(-contribution, plan.priceCents)}`;
          return (
            <fieldset
              key={plan.id}
              className="bg-surface border border-white/5 rounded-xl p-4 space-y-3 min-w-0"
            >
              <legend className="sr-only">
                {plan.name}, {centsToUsd(plan.priceCents)} {plan.billing}
              </legend>
              <p aria-hidden="true" className="text-sm text-text">
                <span className="font-display text-2xl tabular-nums mr-2">
                  {centsToUsd(plan.priceCents)}
                </span>
                {plan.name}, {plan.billing}
              </p>
              <p className="text-xs text-text/70">
                Expected variable cost per sale, where a sale is {plan.sale}.
              </p>
              {COST_LINES.map((line) => (
                <Money
                  key={line.id}
                  id={`whatif-${plan.id}-${line.id}`}
                  label={line.label}
                  value={costs[plan.id][line.id]}
                  describedBy={`whatif-meaning-${line.id}`}
                  onChange={(v) =>
                    setCosts((all) => ({
                      ...all,
                      [plan.id]: { ...all[plan.id], [line.id]: v },
                    }))
                  }
                />
              ))}
              {valid && filled ? (
                <>
                  <dl
                    aria-label={`${plan.name} results`}
                    className="border-t border-white/10 pt-3 space-y-2 text-sm [overflow-wrap:anywhere]"
                  >
                    <div className="flex justify-between gap-3">
                      <dt className="text-text/70">Variable cost per sale</dt>
                      <dd className="tabular-nums">{centsToUsd(variable)}</dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-text/70">Contribution per sale</dt>
                      <dd className={`tabular-nums ${contribution < 0 ? "text-red-300" : ""}`}>
                        {centsToUsd(contribution)}
                      </dd>
                    </div>
                    <div className="flex justify-between gap-3">
                      <dt className="text-text/70">Margin</dt>
                      <dd className="tabular-nums">{margin}</dd>
                    </div>
                    <div>
                      <dt className="text-text/70">Break-even</dt>
                      <dd className="mt-1 text-text">
                        {overheadCents === null
                          ? "Fix the overhead amount to see break-even."
                          : !overhead.trim()
                            ? "Enter your monthly overhead to see break-even."
                            : breakEvenText(
                                breakEven(contribution, overheadCents, plan.months),
                                contribution,
                                plan.months,
                              )}
                      </dd>
                    </div>
                  </dl>
                  {overhead.trim() && overheadCents !== null && targetCents !== null && (
                    <Projection
                      plan={plan.id}
                      contribution={contribution}
                      acquisition={parseDollars(costs[plan.id].acquisition)!}
                      overhead={overheadCents}
                      target={targetCents}
                      payments={volume[plan.id] ?? ""}
                      onPayments={(value) => setVolume((all) => ({ ...all, [plan.id]: value }))}
                    />
                  )}
                </>
              ) : (
                <p className="border-t border-white/10 pt-3 text-sm text-text/70">
                  {valid
                    ? "Enter all four costs to see the contribution per sale."
                    : "Fix the highlighted amount to see results."}
                </p>
              )}
            </fieldset>
          );
        })}
      </div>

      <div className="grid gap-4 text-xs text-text/70 md:grid-cols-2">
        <div>
          <h3 className="text-sm text-text/80 mb-1">How it&apos;s worked out</h3>
          <ul className="list-disc pl-4 space-y-1">
            <li>Variable cost per sale = the four costs added together.</li>
            <li>Contribution per sale = price − variable cost per sale.</li>
            <li>Margin = contribution ÷ price.</li>
            <li>
              Break-even = fixed overhead per month ÷ contribution per sale, rounded up. Each sale
              counts in the month it&apos;s paid.
            </li>
            <li>
              Annual subscribers active at once = fixed overhead per month × 12 ÷ contribution per
              sale, rounded up.
            </li>
          </ul>
        </div>
        <div>
          <h3 className="text-sm text-text/80 mb-1">What it assumes</h3>
          <ul className="list-disc pl-4 space-y-1">
            <li>
              Prices are the proposals in the 2026-08-12 monetization roadmap. They aren&apos;t live
              and nothing here charges anyone.
            </li>
            <li>
              Each scenario assigns all overhead to that offer. Don&apos;t add scenarios together.
            </li>
            <li>
              Acquisition limit per payment = price minus other variable costs minus that
              payment&apos;s share of overhead and your surplus goal. The limit rounds down to the
              cent.
            </li>
            <li>
              It leaves out sales tax, Founding seats, the Blueprint credit toward a first Pro year,
              and churn.
            </li>
          </ul>
        </div>
      </div>
    </section>
  );
}
