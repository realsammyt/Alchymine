import type { PurposeCheckin, PurposeExperiment, PurposePath, PurposeReview } from "./purpose";

const kinds = ["value", "strength", "audience"] as const;

export interface PurposePatterns {
  reviewed: number;
  repeated: { kind: typeof kinds[number]; name: string; count: number }[];
  energy: { action: string; days: number }[];
  days: { tried: number; smaller: number; blocked: number };
  lessons: PurposeReview[];
  /** The last experiment they chose to keep, or the last one reviewed. */
  base: PurposeExperiment;
}

/**
 * Counts of the answers saved in the experiments a person reviewed.
 * Free text is only ever quoted back. Nothing here interprets it.
 * Null until there are two to compare.
 */
export function purposePatterns({ experiments }: PurposePath): PurposePatterns | null {
  const done = experiments.filter((item) => item.review);
  if (done.length < 2) return null;

  const repeated = kinds.flatMap((kind) => {
    const counts = new Map<string, { name: string; count: number }>();
    for (const item of done) {
      const name = item[kind].trim();
      const key = name.toLowerCase();
      counts.set(key, { name, count: (counts.get(key)?.count ?? 0) + 1 });
    }
    return [...counts.values()].filter(({ count }) => count > 1)
      .sort((a, b) => b.count - a.count).map((item) => ({ kind, ...item }));
  });

  // Two experiments can share a date, so count dates and not check-ins.
  const daysOf = (items: PurposeExperiment[], test: (c: PurposeCheckin) => boolean) =>
    new Set(items.flatMap((item) => item.checkins).filter(test).map((c) => c.day)).size;

  // An action carried into another week is one action.
  const byAction = new Map<string, PurposeExperiment[]>();
  for (const item of done) {
    const key = item.action.trim().toLowerCase();
    byAction.set(key, [...(byAction.get(key) ?? []), item]);
  }
  const energy = [...byAction.values()].map((items) => ({
    action: items.at(-1)!.action,
    days: daysOf(items, (c) => c.energy === "more"),
    less: daysOf(items, (c) => c.energy === "less"),
  })).filter(({ days, less }) => days > less)
    .sort((a, b) => b.days - a.days).slice(0, 3)
    .map(({ action, days }) => ({ action, days }));

  return {
    reviewed: done.length,
    repeated,
    energy,
    days: {
      tried: daysOf(done, (c) => c.outcome !== "blocked"),
      smaller: daysOf(done, (c) => c.outcome === "smaller"),
      blocked: daysOf(done, (c) => c.outcome === "blocked"),
    },
    lessons: done.map((item) => item.review!),
    base: done.findLast((item) => item.review!.decision === "keep") ?? done.at(-1)!,
  };
}
