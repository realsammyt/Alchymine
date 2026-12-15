// Display rules and what-if arithmetic for /admin/usage. Pure: no fetching,
// no storage, so everything here is safe to unit test in isolation.

const MICROS_PER_CENT = 10_000;

export function centsToUsd(cents: number): string {
  return (cents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
  });
}

/**
 * Micro-dollars as dollars. Spend rounds up, like the server's own cents, so
 * the page never shows less than was spent; what's left rounds down.
 */
export function usd(micros: number, round: "up" | "down" = "up"): string {
  const cents = (round === "up" ? Math.ceil : Math.floor)(micros / MICROS_PER_CENT);
  return centsToUsd(cents);
}

/**
 * `part` of `whole` to one decimal, truncated so it never reads as past a
 * threshold it hasn't crossed (79.96% shows 79.9%, not 80.0%). Null when
 * there is nothing to divide by.
 */
export function share(part: number, whole: number): string | null {
  if (whole <= 0) return null;
  const permille = Math.floor((part * 1000) / whole);
  if (part > 0 && permille === 0) return "<0.1%";
  return `${(permille / 10).toFixed(1)}%`;
}

export type GateState = "closed" | "reached" | "near" | "clear";

/**
 * Mirrors the server: a limit blocks once it is met, a limit of zero blocks
 * everything, and 80% is where the monthly budget alert fires.
 */
export function gateState(used: number, limit: number): GateState {
  if (limit <= 0) return "closed";
  if (used >= limit) return "reached";
  return used * 5 >= limit * 4 ? "near" : "clear";
}

export const humanize = (s: string) => (s.charAt(0).toUpperCase() + s.slice(1)).replace(/_/g, " ");

// ─── What-if calculator ────────────────────────────────────────────────

export const PLANS = [
  {
    id: "blueprint",
    name: "Blueprint",
    priceCents: 3300,
    billing: "one-time",
    sale: "one purchase",
    months: 1,
  },
  {
    id: "monthly",
    name: "Pro monthly",
    priceCents: 1100,
    billing: "per month",
    sale: "one month's payment",
    months: 1,
  },
  {
    id: "annual",
    name: "Pro annual",
    priceCents: 11100,
    billing: "per year",
    sale: "one year's payment",
    months: 12,
  },
] as const;
export type PlanId = (typeof PLANS)[number]["id"];

export const COST_LINES = [
  {
    id: "model",
    label: "AI model use",
    meaning:
      "Allow for the full month, year or one-time purchase. The measured costs above cover a different time window and a mix of accounts.",
  },
  {
    id: "processing",
    label: "Payment processing",
    meaning: "Your payment processor's fee on that price. Enter the dollar amount.",
  },
  {
    id: "support",
    label: "Support and refunds",
    meaning: "Support time, refunds and chargebacks you expect, averaged over every sale.",
  },
  {
    id: "acquisition",
    label: "Acquisition",
    meaning:
      "Campaign and sales costs divided by payments. For a first purchase, use the full cost of winning a customer. Use 0 to test a renewal with no new spend.",
  },
] as const;
export type CostId = (typeof COST_LINES)[number]["id"];

/** Whole cents from a typed dollar amount. Blank is $0; anything unusable is null. */
export function parseDollars(text: string): number | null {
  const t = text.trim();
  if (t === "") return 0;
  if (!/^(\d{1,9}(\.\d{0,2})?|\.\d{1,2})$/.test(t)) return null;
  return Math.round(Number(t) * 100);
}

/** Cash basis, one offer at a time. Keep the limit in whole cents per
 * payment, rounding down so the scenario can still meet its target. */
export function monthlyScenario({
  payments,
  contribution,
  acquisition,
  overhead,
  target,
}: {
  payments: string;
  contribution: number;
  acquisition: number;
  overhead: number;
  target: number;
}) {
  if (!/^[1-9]\d{0,6}$/.test(payments.trim())) return null;
  const count = Number(payments);
  const afterCosts = contribution * count - overhead;
  if (!Number.isSafeInteger(afterCosts) || !Number.isSafeInteger(contribution * count)) return null;
  const beforeAcquisition = (contribution + acquisition) * count - overhead;
  if (!Number.isSafeInteger(beforeAcquisition - target)) return null;
  return {
    afterCosts,
    maxAcquisition: Math.floor((beforeAcquisition - target) / count),
    shortfall: Math.max(0, target - beforeAcquisition),
  };
}

export type BreakEven =
  | { kind: "loss" }
  | { kind: "nothing-left" }
  | { kind: "flat" }
  | { kind: "first-sale" }
  | { kind: "sales"; perMonth: number; spread: number };

/**
 * How many sales a month cover a month of fixed overhead, counting each
 * sale's contribution in the month it's paid (cash basis). `spread` is the
 * same with a multi-month sale's contribution spread evenly over its term,
 * i.e. how many such subscribers need to be active at once.
 */
export function breakEven(
  contributionCents: number,
  overheadCents: number,
  months: number,
): BreakEven {
  if (contributionCents < 0) return { kind: "loss" };
  if (contributionCents === 0) {
    return { kind: overheadCents > 0 ? "nothing-left" : "flat" };
  }
  if (overheadCents === 0) return { kind: "first-sale" };
  return {
    kind: "sales",
    perMonth: Math.ceil(overheadCents / contributionCents),
    spread: Math.ceil((overheadCents * months) / contributionCents),
  };
}
