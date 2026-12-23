import type { PurposeExperiment, PurposePath, PurposeReview } from "./purpose";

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
 * Counts of a person's own answers across the experiments they reviewed.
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

  const energy = done.map(({ action, checkins }) => {
    const rated = (level: string) => checkins.filter((c) => c.energy === level).length;
    return { action, days: rated("more"), less: rated("less") };
  }).filter(({ days, less }) => days > less)
    .sort((a, b) => b.days - a.days).slice(0, 3)
    .map(({ action, days }) => ({ action, days }));

  const checkins = done.flatMap((item) => item.checkins);
  const count = (outcome: string) => checkins.filter((c) => c.outcome === outcome).length;
  const smaller = count("smaller");
  return {
    reviewed: done.length,
    repeated,
    energy,
    days: { tried: count("tried") + smaller, smaller, blocked: count("blocked") },
    lessons: done.map((item) => item.review!),
    base: done.findLast((item) => item.review!.decision === "keep") ?? done.at(-1)!,
  };
}
