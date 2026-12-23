import { guides } from "@/lib/guides";
import { purposePatterns } from "@/lib/purposePatterns";
import { pathCopy } from "@/lib/purposeExport";
import type { PurposeCheckin, PurposeExperiment, PurposeReview } from "@/lib/purpose";
import { audiences, continuations, continuePlan, guideExperiment, ideasFor, newExperiment, noticingExperiment, reviseClues, strengths, values } from "@/lib/purposeIdeas";
import { DeviceConflict, GUEST_PATH_KEY, deviceCopy, readDevicePath, readPathFile, saveDevicePath } from "@/lib/purposeStorage";

const day = "2028-02-25";
const item = noticingExperiment(day);
const path = { experiments: [item] };

describe("planning from clues", () => {
  it("uses local calendar dates across leap day and year boundaries", () => {
    expect(item.review_day).toBe("2028-03-03");
    expect(newExperiment("2026-12-29").review_day).toBe("2027-01-05");
  });

  it("offers a complete observation exercise when nothing stands out", () => {
    const e = noticingExperiment(day, "a private clue");
    expect(e.audience).toBe("myself");
    expect(e.action).toMatch(/moment/);
    expect(e.moment).toBe("a private clue");
    expect(JSON.stringify(ideasFor(e))).not.toContain(e.moment);
    expect(readDevicePath(JSON.stringify({ experiments: [e] }))).toBeTruthy();
  });

  it("generates usable suggestions for each combination of built-in choices", () => {
    const invalid: string[] = [];
    for (const { name: value } of values) for (const strength of strengths) for (const audience of audiences) {
      const actions = new Set<string>();
      for (const minutes of [5, 15, 30] as const) {
        const clues = { value, strength, audience, minutes };
        const ideas = ideasFor(clues);
        actions.add(ideas.action);
        if (Object.values(ideas).some(s => !s.trim() || s.includes("undefined") || s.length > 360)) {
          invalid.push(JSON.stringify(clues));
        }
      }
      if (actions.size !== 3) invalid.push(value + strength + audience);
    }
    expect(invalid).toEqual([]);
  });

  it("keeps edited answers and adapts untouched ones when clues change", () => {
    const draft = { ...item, action: "Write, then pause.", direction: "My own words." };
    const next = reviseClues(draft, { value: "Belonging", strength: "Listening", audience: "a friend", minutes: 15 });
    expect(next.action).toBe(draft.action);
    expect(next.direction).toBe(draft.direction);
    expect(next.signal).toContain("connected");
    expect(next.fallback).not.toBe(draft.fallback);
    expect(draft.value).toBe("Curiosity");
  });

  it("handles free-text options without exceeding the API limits", () => {
    const ideas = ideasFor({ value: "v".repeat(80), strength: "s".repeat(80), audience: "a".repeat(80), minutes: 30 });
    for (const text of Object.values(ideas)) expect(text.length).toBeLessThanOrEqual(360);
  });
});

describe("starting points and ways to carry on", () => {
  it("opens every guide as a complete, savable plan", () => {
    for (const { starter } of guides) {
      const plan = guideExperiment(day, "#try-" + starter);
      expect([starter, readDevicePath(JSON.stringify({ experiments: [plan] }))]).toEqual([starter, { experiments: [plan] }]);
    }
    expect(guideExperiment(day, "#try-unknown")).toBeNull();
  });

  it("keeps the direction and stays savable whichever way someone carries on", () => {
    const plan = { ...item, direction: "My own words.", action: "My own action." };
    for (const { value } of continuations) {
      const next = { ...plan, ...continuePlan(plan, value) };
      expect(next.direction).toBe("My own words.");
      expect(readDevicePath(JSON.stringify({ experiments: [next] }))).toBeTruthy();
    }
    expect(continuePlan(plan, "longer")).toMatchObject({ minutes: 15, action: "My own action." });
    expect(continuePlan({ ...plan, minutes: 15 }, "longer").minutes).toBe(30);
    // A suggested action grows with the time. Going back restores the original.
    expect(continuePlan(item, "longer").action).not.toBe(item.action);
    expect(continuePlan(item, "again").action).toBe(item.action);
  });
});

describe("looking across experiments", () => {
  const entry = (energy: PurposeCheckin["energy"], date: number, outcome: PurposeCheckin["outcome"] = "tried"): PurposeCheckin =>
    ({ day: "2028-03-0" + date, outcome, energy, note: "" });
  const done = (patch: Partial<PurposeExperiment>, decision: PurposeReview["decision"] = "keep"): PurposeExperiment =>
    ({ ...item, review: { day, decision, learning: "Lesson from " + (patch.action ?? "it") }, ...patch });

  it("waits for two reviews and leaves an open experiment out", () => {
    expect(purposePatterns({ experiments: [done({})] })).toBeNull();
    expect(purposePatterns({ experiments: [done({}), item] })).toBeNull();
    expect(purposePatterns({ experiments: [done({}), done({}), item] })?.reviewed).toBe(2);
  });

  it("counts repeated choices regardless of case and ignores one-offs", () => {
    const { repeated } = purposePatterns({ experiments: [
      done({ value: "Gardening", strength: "Listening", audience: "myself" }),
      done({ value: "gardening ", strength: "Explaining", audience: "a friend" }),
      done({ value: "Care", strength: "Organizing", audience: "a friend" }),
    ] })!;
    expect(repeated).toEqual([
      { kind: "value", name: "gardening", count: 2 },
      { kind: "audience", name: "a friend", count: 2 },
    ]);
  });

  it("names an action only when more days added energy than took it", () => {
    const result = purposePatterns({ experiments: [
      done({ action: "mixed", checkins: [entry("more", 1), entry("less", 2)] }),
      done({ action: "once", checkins: [entry("more", 3), entry(null, 4, "blocked")] }),
      done({ action: "often", checkins: [entry("more", 5), entry("more", 6, "smaller"), entry("less", 7)] }),
    ] })!;
    expect(result.energy).toEqual([{ action: "often", days: 2 }, { action: "once", days: 1 }]);
    expect(result.days).toEqual({ tried: 6, smaller: 1, blocked: 1 });
  });

  it("adds up an action carried into another week and counts each date once", () => {
    const result = purposePatterns({ experiments: [
      done({ action: "Draw", checkins: [entry("more", 1), entry("more", 2)] }),
      done({ action: "draw ", checkins: [entry("more", 2), entry("more", 3)] }),
    ] })!;
    expect(result.energy).toEqual([{ action: "draw ", days: 3 }]);
    expect(result.days.tried).toBe(3);
  });

  it("starts from the last experiment someone kept, or the latest if none were", () => {
    const kept = done({ action: "kept" });
    expect(purposePatterns({ experiments: [kept, done({ action: "let go" }, "release")] })!.base).toBe(kept);
    const last = done({ action: "last" }, "adjust");
    expect(purposePatterns({ experiments: [done({}, "release"), last] })!.base).toBe(last);
  });
});

describe("a copy to open later", () => {
  // jsdom has no Blob.text().
  const file = (text: string, size = text.length) => ({ size, text: async () => text }) as File;

  it("opens the same path again and refuses anything else", async () => {
    expect(await readPathFile(file(pathCopy(path)))).toEqual(path);
    expect(await readPathFile(file("My purpose path"))).toBeNull();
    expect(await readPathFile(file(JSON.stringify({ ...path, extra: 1 })))).toBeNull();
  });

  it("does not read an oversized file", async () => {
    const big = { size: 20_000_000, text: jest.fn() };
    expect(await readPathFile(big as unknown as File)).toBeNull();
    expect(big.text).not.toHaveBeenCalled();
  });
});

describe("voluntary browser copies", () => {
  beforeEach(() => localStorage.clear());

  it("compares the previous copy before both save and clear", async () => {
    const stored = await saveDevicePath(null, path);
    expect(readDevicePath(deviceCopy()!)).toEqual(path);
    const later = await saveDevicePath(stored, { experiments: [{ ...item, cue: "Tomorrow" }] });
    await expect(saveDevicePath(stored, path)).rejects.toBeInstanceOf(DeviceConflict);
    await expect(saveDevicePath(stored, null)).rejects.toBeInstanceOf(DeviceConflict);
    await expect(saveDevicePath(null, path)).rejects.toBeInstanceOf(DeviceConflict);
    expect(deviceCopy()).toBe(later);
    expect(await saveDevicePath(later, null)).toBeNull();
    expect(deviceCopy()).toBeNull();
  });

  it("serialises edits with the browser lock where available", async () => {
    const request = jest.fn((_name, callback) => callback());
    Object.defineProperty(navigator, "locks", { value: { request }, configurable: true });
    try {
      await saveDevicePath(null, path);
      expect(request).toHaveBeenCalledWith(GUEST_PATH_KEY, expect.any(Function));
    } finally {
      Reflect.deleteProperty(navigator, "locks");
    }
  });

  it("treats denied storage as no copy, surfaces refused writes and leaves the page usable", async () => {
    const get = jest.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("denied"); });
    try {
      expect(deviceCopy()).toBeNull();
      await expect(saveDevicePath(null, path)).rejects.toThrow("denied");
    } finally {
      get.mockRestore();
    }
  });

  const check = { day, outcome: "tried", energy: "same", note: "mine" };
  const review = { day, decision: "keep", learning: "mine" };
  const badCopies = [
    "{", "null", "[]", '{"experiments":[]}',
    JSON.stringify({ ...path, hidden: "must not be imported" }),
    JSON.stringify({ experiments: [item, item] }),
    JSON.stringify({ experiments: Array(53).fill({ ...item, review }) }),
    ...[
      { action: " " }, { value: "x".repeat(81) }, { cue: null }, { minutes: 0 }, { extra: "x" },
      { start_day: "2028-02-30" }, { review_day: "2028-02-24" },
      { checkins: [check, check] }, { checkins: [null] },
      { checkins: [{ ...check, day: "2028-02-24" }] },
      { checkins: [{ ...check, extra: "x" }] },
      { checkins: [{ ...check, outcome: "bad" }] },
      { checkins: [{ ...check, day: "2028-02-27" }], review },
      { review: { ...review, decision: "bad" } }, { review: { ...review, extra: "x" } },
    ].map((patch) => JSON.stringify({ experiments: [{ ...item, ...patch }] })),
  ];
  it.each(badCopies.map((raw, i) => [i, raw] as const))("refuses malformed or unexpected fields in copy %i", (_i, raw) => {
    expect(readDevicePath(raw)).toBeNull();
  });
});
