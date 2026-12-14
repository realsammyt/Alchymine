import { audiences, ideasFor, newExperiment, noticingExperiment, reviseClues, strengths, values } from "@/lib/purposeIdeas";
import { DeviceConflict, GUEST_PATH_KEY, deviceCopy, readDevicePath, saveDevicePath } from "@/lib/purposeStorage";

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
